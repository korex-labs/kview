package server

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/korex-labs/kview/v5/internal/cluster"
	policyv1 "k8s.io/api/policy/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/apimachinery/pkg/util/intstr"
	"k8s.io/apimachinery/pkg/util/validation"
)

type pdbRow struct {
	Name               string                `json:"name"`
	Namespace          string                `json:"namespace"`
	UID                string                `json:"uid"`
	MinAvailable       *string               `json:"minAvailable"`
	MaxUnavailable     *string               `json:"maxUnavailable"`
	Selector           *metav1.LabelSelector `json:"selector"`
	CurrentHealthy     int32                 `json:"currentHealthy"`
	DesiredHealthy     int32                 `json:"desiredHealthy"`
	ExpectedPods       int32                 `json:"expectedPods"`
	DisruptionsAllowed int32                 `json:"disruptionsAllowed"`
	ObservedGeneration int64                 `json:"observedGeneration"`
	Generation         int64                 `json:"generation"`
}

func pdbThreshold(v *intstr.IntOrString) *string {
	if v == nil {
		return nil
	}
	s := v.String()
	return &s
}
func projectPDB(v *policyv1.PodDisruptionBudget) pdbRow {
	return pdbRow{Name: v.Name, Namespace: v.Namespace, UID: string(v.UID), MinAvailable: pdbThreshold(v.Spec.MinAvailable), MaxUnavailable: pdbThreshold(v.Spec.MaxUnavailable), Selector: v.Spec.Selector, CurrentHealthy: v.Status.CurrentHealthy, DesiredHealthy: v.Status.DesiredHealthy, ExpectedPods: v.Status.ExpectedPods, DisruptionsAllowed: v.Status.DisruptionsAllowed, ObservedGeneration: v.Status.ObservedGeneration, Generation: v.Generation}
}

func (s *Server) registerPDBRoutes(api chi.Router) {
	api.Get("/poddisruptionbudgets", s.readPDBs)
	api.Get("/poddisruptionbudgets/{name}", s.readPDBs)
}
func (s *Server) readPDBs(w http.ResponseWriter, r *http.Request) {
	active, ok := inspectionContext(w, r)
	if !ok {
		return
	}
	name := chi.URLParam(r, "name")
	q, err := url.ParseQuery(r.URL.RawQuery)
	ns, pod, uid := q.Get("namespace"), q.Get("pod"), q.Get("uid")
	if err != nil || len(validation.IsDNS1123Label(ns)) != 0 || name != "" && len(validation.IsDNS1123Subdomain(name)) != 0 {
		writeErrorResponse(w, 400, "invalid namespace or resource name")
		return
	}
	for key, values := range q {
		allowed := key == "namespace" ||
			key == "pod" && name == "" && len(validation.IsDNS1123Subdomain(pod)) == 0 ||
			key == "uid" && pod != "" && uid != "" && strings.TrimSpace(uid) == uid && len(uid) <= 128
		if len(values) != 1 || !allowed {
			writeErrorResponse(w, 400, "invalid disruption budget query")
			return
		}
	}
	timeout := ctxTimeoutList
	if name != "" {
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
	c := clients.Clientset.PolicyV1().PodDisruptionBudgets(ns)
	if name != "" {
		v, e := c.Get(ctx, name, metav1.GetOptions{})
		if e != nil {
			writeInspectionReadError(w, e)
			return
		}
		writeJSON(w, 200, map[string]any{"active": active, "item": projectPDB(v)})
		return
	}
	var podLabels labels.Set
	if pod != "" {
		v, e := clients.Clientset.CoreV1().Pods(ns).Get(ctx, pod, metav1.GetOptions{})
		if e != nil {
			writeInspectionReadError(w, e)
			return
		}
		if uid != "" && uid != string(v.UID) {
			writeErrorResponse(w, 409, "pod identity changed")
			return
		}
		podLabels = labels.Set(v.Labels)
	}
	rows, err := inspectionList(func(o metav1.ListOptions) ([]policyv1.PodDisruptionBudget, string, error) {
		v, e := c.List(ctx, o)
		if e != nil {
			return nil, "", e
		}
		return v.Items, v.Continue, nil
	}, func(v *policyv1.PodDisruptionBudget) (any, bool, error) {
		if pod != "" {
			sel, e := metav1.LabelSelectorAsSelector(v.Spec.Selector)
			if e != nil {
				return nil, false, e
			}
			if !sel.Matches(podLabels) {
				return nil, false, nil
			}
		}
		return projectPDB(v), true, nil
	})
	if err != nil {
		writeInspectionReadError(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"active": active, "items": rows})
}
