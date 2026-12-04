package server

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	storagev1 "k8s.io/api/storage/v1"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/korex-labs/kview/v5/internal/cluster"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

func inspectionTestRouter(t *testing.T, upstream string) http.Handler {
	t.Helper()
	cfg := strings.Replace(minimalKubeconfig, "https://127.0.0.1:16443", upstream, 1)
	p := filepath.Join(t.TempDir(), "config")
	if err := os.WriteFile(p, []byte(cfg), 0600); err != nil {
		t.Fatal(err)
	}
	mgr, err := cluster.NewManagerWithLoggerAndConfig(discardLogger{}, p)
	if err != nil {
		t.Fatal(err)
	}
	s, _ := newTestServer(t)
	s.mgr = mgr
	s.SetReadOnly(true)
	return s.Router()
}

func TestStorageRoutes(t *testing.T) {
	const sc = `{"apiVersion":"storage.k8s.io/v1","kind":"StorageClass","metadata":{"name":"fast","uid":"sc1","annotations":{"storageclass.kubernetes.io/is-default-class":"true","private":"secret-data"}},"provisioner":"disk","parameters":{"credential":"secret-data"},"volumeBindingMode":"Immediate","reclaimPolicy":"Retain","allowVolumeExpansion":false}`
	const va = `{"apiVersion":"storage.k8s.io/v1","kind":"VolumeAttachment","metadata":{"name":"attached","uid":"a1"},"spec":{"nodeName":"node","attacher":"disk","source":{"persistentVolumeName":"pv1"}},"status":{"attached":true,"attachmentMetadata":{"x":"secret-data"},"attachError":{"message":"device still in use"},"detachError":{"message":"detach timed out"}}}`
	const scRow = `{"name":"fast","uid":"sc1","isDefault":true,"provisioner":"disk","volumeBindingMode":"Immediate","reclaimPolicy":"Retain","allowVolumeExpansion":false}`
	const vaRow = `{"name":"attached","uid":"a1","nodeName":"node","attacher":"disk","persistentVolumeName":"pv1","attached":true,"attachError":"Attach failed","detachError":"Detach failed"}`
	var logs bytes.Buffer
	previous := log.Writer()
	log.SetOutput(&logs)
	defer func() {
		log.SetOutput(previous)
		for _, private := range []string{"device still in use", "detach timed out", "secret-data"} {
			if strings.Contains(logs.String(), private) {
				t.Error("private detail in logs")
			}
		}
	}()
	var calls atomic.Int32
	fake := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		if r.Method != "GET" {
			t.Errorf("upstream %s", r.Method)
		}
		switch r.URL.Path {
		case "/apis/storage.k8s.io/v1/storageclasses":
			if _, err := fmt.Fprintf(w, `{"kind":"StorageClassList","apiVersion":"storage.k8s.io/v1","items":[%s]}`, sc); err != nil {
				t.Error(err)
			}
		case "/apis/storage.k8s.io/v1/storageclasses/fast":
			if _, err := fmt.Fprint(w, sc); err != nil {
				t.Error(err)
			}
		case "/apis/storage.k8s.io/v1/volumeattachments/attached":
			if _, err := fmt.Fprint(w, va); err != nil {
				t.Error(err)
			}
		case "/apis/storage.k8s.io/v1/volumeattachments":
			if r.URL.Query().Get("limit") != "500" {
				t.Error("unbounded list")
			}
			if r.URL.Query().Get("continue") == "next" {
				if _, err := fmt.Fprintf(w, `{"kind":"VolumeAttachmentList","apiVersion":"storage.k8s.io/v1","items":[%s]}`, va); err != nil {
					t.Error(err)
				}
			} else {
				if _, err := fmt.Fprint(w, `{"kind":"VolumeAttachmentList","apiVersion":"storage.k8s.io/v1","metadata":{"continue":"next"},"items":[{"spec":{"source":{"persistentVolumeName":"pv10"}}}]}`); err != nil {
					t.Error(err)
				}
			}
		case "/apis/storage.k8s.io/v1/volumeattachments/denied":
			w.WriteHeader(403)
			if _, err := fmt.Fprint(w, `{"kind":"Status","apiVersion":"v1","reason":"Forbidden","code":403,"message":"secret-data"}`); err != nil {
				t.Error(err)
			}
		case "/apis/storage.k8s.io/v1/storageclasses/gone":
			w.WriteHeader(404)
			if _, err := fmt.Fprint(w, `{"kind":"Status","apiVersion":"v1","reason":"NotFound","code":404}`); err != nil {
				t.Error(err)
			}
		default:
			t.Errorf("unexpected upstream path: %s", r.URL.Path)
			w.WriteHeader(500)
		}
	}))
	defer fake.Close()
	h := inspectionTestRouter(t, fake.URL)
	for _, tc := range []struct {
		path, ctx, token string
		status           int
		reads            int32
		want             string
	}{
		{"storageclasses", "test-context", testToken, 200, 1, `{"active":"test-context","items":[` + scRow + `]}`},
		{"storageclasses/fast", "test-context", testToken, 200, 1, `{"active":"test-context","item":` + scRow + `}`},
		{"volumeattachments/attached", "test-context", testToken, 200, 1, `{"active":"test-context","item":` + strings.NewReplacer("Attach failed", "device still in use", "Detach failed", "detach timed out").Replace(vaRow) + `}`},
		{"volumeattachments?pv=pv1", "test-context", testToken, 200, 2, `{"active":"test-context","items":[` + vaRow + `]}`},
		{"volumeattachments?pv=other", "test-context", testToken, 200, 2, `{"active":"test-context","items":[]}`},
		{"volumeattachments/attached", "test-context", "", 401, 0, ""},
		{"volumeattachments/denied", "test-context", testToken, 403, 1, `{"message":"Forbidden"}`},
		{"storageclasses/gone", "test-context", testToken, 404, 1, `{"message":"Not Found"}`},
		{"storageclasses", "", testToken, 400, 0, ""}, {"storageclasses", "unknown", testToken, 400, 0, ""}, {"storageclasses", "test-context", "", 401, 0, ""},
		{"volumeattachments?pv=", "test-context", testToken, 400, 0, ""}, {"volumeattachments?pv=x&pv=y", "test-context", testToken, 400, 0, ""}, {"storageclasses?namespace=x", "test-context", testToken, 400, 0, ""}, {"volumeattachments?pv=x%2Fy", "test-context", testToken, 400, 0, ""},
	} {
		t.Run(tc.path+"/"+tc.ctx, func(t *testing.T) {
			before := calls.Load()
			r := doReqWithHeader(t, h, "GET", "/api/"+tc.path, map[string]string{"Authorization": "Bearer " + tc.token, "X-Kview-Context": tc.ctx}, nil)
			if r.Code != tc.status || calls.Load()-before != tc.reads || strings.Contains(r.Body.String(), "secret-data") {
				t.Fatalf("status %d reads %d body %s", r.Code, calls.Load()-before, r.Body.String())
			}
			if tc.want != "" {
				var want, got any
				if json.Unmarshal([]byte(tc.want), &want) != nil || json.Unmarshal(r.Body.Bytes(), &got) != nil || !reflect.DeepEqual(want, got) {
					t.Fatalf("wire: %s want %s", r.Body.String(), tc.want)
				}
			}
		})
	}
}
func TestStorageAttachmentErrorBound(t *testing.T) {
	got := attachmentDetailError(&storagev1.VolumeError{Message: strings.Repeat("界", 400)}, "")
	if want := strings.Repeat("界", 340) + "…"; got != want {
		t.Fatalf("unexpected truncated error (%d bytes)", len(got))
	}
}

func TestStorageReadLimit(t *testing.T) {
	n := 0
	v, e := storageRead(context.Background(), "", nil, func(metav1.ListOptions) ([]int, string, error) { n++; return []int{1}, "more", nil }, func(v *int) (any, bool) { return v, true })
	if v != nil || !errors.Is(e, errStorageLimit) || n != storageMaxPages {
		t.Fatalf("result %v err %v pages %d", v, e, n)
	}
}
