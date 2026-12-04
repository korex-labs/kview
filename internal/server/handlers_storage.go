package server

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/korex-labs/kview/v5/internal/cluster"
	corev1 "k8s.io/api/core/v1"
	storagev1 "k8s.io/api/storage/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/validation"
)

type storageClassRow struct {
	Name                 string                                `json:"name"`
	UID                  string                                `json:"uid"`
	Provisioner          string                                `json:"provisioner"`
	IsDefault            bool                                  `json:"isDefault"`
	VolumeBindingMode    *storagev1.VolumeBindingMode          `json:"volumeBindingMode"`
	ReclaimPolicy        *corev1.PersistentVolumeReclaimPolicy `json:"reclaimPolicy"`
	AllowVolumeExpansion *bool                                 `json:"allowVolumeExpansion"`
}

func classRow(v *storagev1.StorageClass) storageClassRow {

	return storageClassRow{Name: v.Name, UID: string(v.UID), Provisioner: v.Provisioner, IsDefault: v.Annotations["storageclass.kubernetes.io/is-default-class"] == "true" || v.Annotations["storageclass.beta.kubernetes.io/is-default-class"] == "true", VolumeBindingMode: v.VolumeBindingMode, ReclaimPolicy: v.ReclaimPolicy, AllowVolumeExpansion: v.AllowVolumeExpansion}
}

type attachmentRow struct {
	Name                 string `json:"name"`
	UID                  string `json:"uid"`
	Attacher             string `json:"attacher"`
	NodeName             string `json:"nodeName"`
	PersistentVolumeName string `json:"persistentVolumeName"`
	Attached             bool   `json:"attached"`
	AttachError          string `json:"attachError"`
	DetachError          string `json:"detachError"`
}

func volumeRow(v *storagev1.VolumeAttachment) attachmentRow {
	row := attachmentRow{Name: v.Name, UID: string(v.UID), Attacher: v.Spec.Attacher, NodeName: v.Spec.NodeName, Attached: v.Status.Attached}
	if v.Spec.Source.PersistentVolumeName != nil {
		row.PersistentVolumeName = *v.Spec.Source.PersistentVolumeName
	}
	// List and PV lookup return failure markers only, never driver text.
	if v.Status.AttachError != nil {
		row.AttachError = "Attach failed"
	}
	if v.Status.DetachError != nil {
		row.DetachError = "Detach failed"
	}
	return row
}

// Driver text is unstructured. Only a successful explicit attachment GET may
// include it; keep the payload bounded without splitting a UTF-8 character.
func attachmentDetailError(e *storagev1.VolumeError, fallback string) string {
	if e == nil || e.Message == "" {
		return fallback
	}
	const maxBytes = 1024
	if len(e.Message) <= maxBytes {
		return e.Message
	}
	n := maxBytes - len("…")
	for !utf8.RuneStart(e.Message[n]) {
		n--
	}
	return e.Message[:n] + "…"
}

const storagePageSize = 500
const storageMaxPages = 20

var errStorageLimit = errors.New("storage list exceeds read limit")

// Kubernetes does not guarantee a PV-name field selector for VolumeAttachments.
// Filter while paging, count unfiltered work, and never return partial success.
func storageRead[T any](ctx context.Context, name string, get func(context.Context, string, metav1.GetOptions) (*T, error), page func(metav1.ListOptions) ([]T, string, error), project func(*T) (any, bool)) (any, error) {
	if name != "" {
		v, err := get(ctx, name, metav1.GetOptions{})
		if err != nil {
			return nil, err
		}
		row, _ := project(v)
		return row, nil
	}
	rows, err := inspectionList(page, func(v *T) (any, bool, error) { row, ok := project(v); return row, ok, nil })
	if err != nil {
		return nil, err
	}
	return rows, nil
}

func inspectionList[T any](page func(metav1.ListOptions) ([]T, string, error), project func(*T) (any, bool, error)) ([]any, error) {
	rows := make([]any, 0)
	opts := metav1.ListOptions{Limit: storagePageSize}
	for range storageMaxPages {
		vs, next, err := page(opts)
		if err != nil {
			return nil, err
		}
		if len(vs) > storagePageSize {
			return nil, errStorageLimit
		}
		for i := range vs {
			row, ok, e := project(&vs[i])
			if e != nil {
				return nil, e
			}
			if ok {
				rows = append(rows, row)
			}
		}
		if next == "" {
			return rows, nil
		}
		opts.Continue = next
	}
	return nil, errStorageLimit
}
func inspectionContext(w http.ResponseWriter, r *http.Request) (string, bool) {
	active := r.Header.Get("X-Kview-Context")
	if len(r.Header.Values("X-Kview-Context")) != 1 || active == "" || active != strings.TrimSpace(active) {
		writeErrorResponse(w, 400, "explicit context required")
		return "", false
	}
	return active, true
}

func writeInspectionReadError(w http.ResponseWriter, err error) {
	status := 502
	var apiStatus apierrors.APIStatus
	switch {
	case errors.Is(err, errStorageLimit):
		writeErrorResponse(w, 503, "resource list exceeds read limit")
		return
	case errors.Is(err, context.DeadlineExceeded):
		status = 504
	case errors.As(err, &apiStatus):
		if code := int(apiStatus.Status().Code); code >= 400 && code <= 599 {
			status = code
		}
	}
	writeErrorResponse(w, status, http.StatusText(status))
}

func (s *Server) registerStorageRoutes(api chi.Router) {
	for _, kind := range []string{"storageclasses", "volumeattachments"} {
		api.Get("/"+kind, s.storageHandler(kind, false))
		api.Get("/"+kind+"/{name}", s.storageHandler(kind, true))
	}
}
func (s *Server) storageHandler(kind string, detail bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		active, ok := inspectionContext(w, r)
		if !ok {
			return
		}
		name := chi.URLParam(r, "name")
		if detail && len(validation.IsDNS1123Subdomain(name)) != 0 {
			writeErrorResponse(w, 400, "invalid resource name")
			return
		}
		q, err := url.ParseQuery(r.URL.RawQuery)
		pv := q.Get("pv")
		if err != nil || len(q) > 0 && (detail || kind != "volumeattachments" || len(q) != 1 || len(q["pv"]) != 1 || len(validation.IsDNS1123Subdomain(pv)) != 0) {
			writeErrorResponse(w, 400, "invalid storage query")
			return
		}
		timeout := ctxTimeoutList
		if detail {
			timeout = ctxTimeoutDetail
		}
		ctx, cancel := context.WithTimeout(r.Context(), timeout)
		defer cancel()
		clients, _, err := s.mgr.GetClientsForContext(ctx, active)
		if errors.Is(err, cluster.ErrUnknownContext) {
			writeErrorResponse(w, 400, "unknown context")
			return
		}
		if err != nil {
			writeErrorResponse(w, 503, "context unavailable")
			return
		}
		var result any
		if kind == "storageclasses" {
			c := clients.Clientset.StorageV1().StorageClasses()
			result, err = storageRead(ctx, name, c.Get, func(o metav1.ListOptions) ([]storagev1.StorageClass, string, error) {
				list, e := c.List(ctx, o)
				if e != nil {
					return nil, "", e
				}
				return list.Items, list.Continue, nil
			}, func(v *storagev1.StorageClass) (any, bool) { return classRow(v), true })
		} else {
			c := clients.Clientset.StorageV1().VolumeAttachments()
			result, err = storageRead(ctx, name, c.Get, func(o metav1.ListOptions) ([]storagev1.VolumeAttachment, string, error) {
				list, e := c.List(ctx, o)
				if e != nil {
					return nil, "", e
				}
				return list.Items, list.Continue, nil
			}, func(v *storagev1.VolumeAttachment) (any, bool) {
				row := volumeRow(v)
				if detail {
					w.Header().Set("Cache-Control", "no-store")
					row.AttachError = attachmentDetailError(v.Status.AttachError, row.AttachError)
					row.DetachError = attachmentDetailError(v.Status.DetachError, row.DetachError)
				}
				return row, pv == "" || pv == row.PersistentVolumeName
			})
		}
		if err != nil {
			writeInspectionReadError(w, err)
			return
		}
		key := "items"
		if detail {
			key = "item"
		}
		writeJSON(w, 200, map[string]any{"active": active, key: result})
	}
}
