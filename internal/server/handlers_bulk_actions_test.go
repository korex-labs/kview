package server

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/korex-labs/kview/v5/internal/kube/actions"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes/scheme"
)

func TestBulkActionsWire(t *testing.T) {
	for _, tc := range []struct{ id, group, resource, ns, kind, params string }{
		{"job.delete", "batch", "jobs", "work", "Job", `{"force":true,"propagationPolicy":"Foreground"}`},
		{"customresourcedefinitions.delete", "apiextensions.k8s.io", "customresourcedefinitions", "", "CustomResourceDefinition", `{"force":true,"propagationPolicy":"Foreground"}`},
		{"cronjob.suspend", "batch", "cronjobs", "work", "CronJob", `{"suspend":true}`},
		{"cronjob.suspend", "batch", "cronjobs", "work", "CronJob", `{"suspend":false}`},
		{"restart", "apps", "deployments", "work", "Deployment", `{}`}, {"daemonset.restart", "apps", "daemonsets", "work", "DaemonSet", `{}`}, {"statefulset.restart", "apps", "statefulsets", "work", "StatefulSet", `{}`},
		{"scale", "apps", "deployments", "work", "Deployment", `{"replicas":0}`}, {"statefulset.scale", "apps", "statefulsets", "work", "StatefulSet", `{"replicas":0}`}, {"replicaset.scale", "apps", "replicasets", "work", "ReplicaSet", `{"replicas":0}`},
	} {
		t.Run(tc.id, func(t *testing.T) {
			var calls atomic.Int32
			version := tc.group + "/v1"
			base := "/apis/" + version + "/"
			if tc.ns != "" {
				base += "namespaces/" + tc.ns + "/"
			}
			base += tc.resource + "/"
			s, _ := workloadLiveServer(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				name := path.Base(r.URL.Path)
				if r.URL.Path != base+name {
					t.Errorf("unexpected path %s", r.URL.Path)
				}
				raw, err := io.ReadAll(r.Body)
				if err != nil {
					t.Error(err)
					return
				}
				var uid string
				if strings.HasSuffix(tc.id, ".delete") {
					if r.Method != "DELETE" {
						t.Errorf("method %s", r.Method)
					}
					opts := metav1.DeleteOptions{}
					if r.Header.Get("Content-Type") == "application/vnd.kubernetes.protobuf" {
						_, _, err = scheme.Codecs.UniversalDeserializer().Decode(raw, nil, &opts)
					} else {
						err = json.Unmarshal(raw, &opts)
					}
					if err != nil || opts.Preconditions == nil || opts.Preconditions.UID == nil || opts.GracePeriodSeconds == nil || *opts.GracePeriodSeconds != 0 || opts.PropagationPolicy == nil || *opts.PropagationPolicy != "Foreground" {
						t.Errorf("bad delete options %#v: %v", opts, err)
						return
					}
					uid = string(*opts.Preconditions.UID)
				} else {
					if r.Method != "PATCH" || r.Header.Get("Content-Type") != "application/merge-patch+json" {
						t.Errorf("unexpected method/type %s %s", r.Method, r.Header.Get("Content-Type"))
					}
					var patch struct {
						Metadata struct{ UID string }
						Spec     map[string]any
					}
					if err = json.Unmarshal(raw, &patch); err != nil {
						t.Error(err)
						return
					}
					uid = patch.Metadata.UID
					if strings.HasSuffix(tc.id, "restart") {
						var p struct {
							Spec struct {
								Template struct {
									Metadata struct{ Annotations map[string]string }
								}
							}
						}
						if json.Unmarshal(raw, &p) != nil || p.Spec.Template.Metadata.Annotations["kubectl.kubernetes.io/restartedAt"] == "" {
							t.Errorf("invalid restart: %s", raw)
						}
					} else {
						var params map[string]any
						_ = json.Unmarshal([]byte(tc.params), &params)
						if !reflect.DeepEqual(patch.Spec, params) {
							t.Errorf("unexpected spec: %s", raw)
						}
					}
				}
				if uid != "selected-"+name {
					t.Errorf("wrong uid: %q for %s", uid, name)
				}
				w.Header().Set("Content-Type", "application/json")
				// The first name has been recreated. Reject its write; the following UID still matches.
				liveUID := "selected-" + name
				if name == "replaced" {
					liveUID = "replacement"
				}
				if uid != liveUID {
					w.WriteHeader(409)
					if _, err := fmt.Fprint(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Conflict","code":409}`); err != nil {
						t.Error(err)
					}
					return
				}
				if _, err := fmt.Fprintf(w, `{"kind":%q,"apiVersion":%q,"metadata":{"uid":%q}}`, tc.kind, version, uid); err != nil {
					t.Error(err)
				}
			}))
			s.actions.RegisterNativeBulkActions()
			req := actions.BulkRequest{Action: tc.id, Group: tc.group, Resource: tc.resource, APIVersion: version, Targets: []actions.BulkTarget{{Namespace: tc.ns, Name: "replaced", UID: "selected-replaced"}, {Namespace: tc.ns, Name: "present", UID: "selected-present"}}}
			_ = json.Unmarshal([]byte(tc.params), &req.Params)
			rec := bulkPost(t, s.Router(), req, "test-context")
			var out struct{ Results []bulkActionResult }
			if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &out) != nil || len(out.Results) != 2 {
				t.Fatalf("response %d %s", rec.Code, rec.Body.String())
			}
			for i, want := range []string{"conflict", "ok"} {
				v := out.Results[i]
				if v.BulkTarget != req.Targets[i] || v.Status != want || v.Message == "" {
					t.Fatalf("result %d: %+v", i, v)
				}
			}
			if calls.Load() != 2 {
				t.Fatalf("got %d upstream requests", calls.Load())
			}
		})
	}
}
func bulkPost(t *testing.T, h http.Handler, req actions.BulkRequest, ctx string) *httptest.ResponseRecorder {
	t.Helper()
	return doReqWithHeader(t, h, "POST", "/api/actions/bulk", map[string]string{"Authorization": "Bearer " + testToken, "X-Kview-Context": ctx}, toJSON(t, req))
}

func TestBulkAdmission(t *testing.T) {
	var calls atomic.Int32
	s, _ := workloadLiveServer(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { calls.Add(1); w.WriteHeader(500) }))
	h := s.Router()
	base := actions.BulkRequest{Action: "job.delete", Group: "batch", APIVersion: "batch/v1", Resource: "jobs", Targets: []actions.BulkTarget{{Namespace: "work", Name: "job", UID: "old"}}}
	if got := bulkPost(t, h, base, "test-context").Code; got != 400 {
		t.Fatalf("unregistered action: %d", got)
	}
	s.actions.RegisterNativeBulkActions()
	for _, tc := range []struct {
		name   string
		change func(*actions.BulkRequest)
	}{
		{"missing UID in second target", func(b *actions.BulkRequest) {
			b.Targets = append(b.Targets, actions.BulkTarget{Namespace: "work", Name: "next"})
		}},
		{"duplicate name different UID", func(b *actions.BulkRequest) { v := b.Targets[0]; v.UID = "new"; b.Targets = append(b.Targets, v) }},
		{"empty", func(b *actions.BulkRequest) { b.Targets = nil }}, {"over limit", func(b *actions.BulkRequest) { b.Targets = make([]actions.BulkTarget, 51) }},
		{"namespace", func(b *actions.BulkRequest) { b.Targets[0].Namespace = "" }}, {"cluster scope", func(b *actions.BulkRequest) {
			b.Action = "nodes.delete"
			b.Resource = "nodes"
			b.Group = ""
			b.APIVersion = "v1"
		}},
		{"version", func(b *actions.BulkRequest) { b.APIVersion = "batch/v2" }}, {"resource", func(b *actions.BulkRequest) { b.Resource = "pods" }},
		{"custom", func(b *actions.BulkRequest) { b.Action = "customresource.delete" }}, {"force type", func(b *actions.BulkRequest) { b.Params = map[string]any{"force": "yes"} }}, {"unknown param", func(b *actions.BulkRequest) { b.Params = map[string]any{"selector": "all"} }},
		{"overflow", func(b *actions.BulkRequest) {
			b.Action = "scale"
			b.Group = "apps"
			b.Resource = "deployments"
			b.APIVersion = "apps/v1"
			b.Params = map[string]any{"replicas": 2147483648}
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			b := base
			b.Targets = append([]actions.BulkTarget(nil), base.Targets...)
			tc.change(&b)
			if got := bulkPost(t, h, b, "test-context"); got.Code != 400 {
				t.Fatalf("got %d: %s", got.Code, got.Body.String())
			}
		})
	}
	if got := bulkPost(t, h, base, "").Code; got != 400 {
		t.Fatalf("missing context: %d", got)
	}
	if got := bulkPost(t, h, base, "not-configured").Code; got != 404 {
		t.Fatalf("unknown context: %d", got)
	}
	if got := doReq(t, h, "POST", "/api/actions/bulk", "", toJSON(t, base)).Code; got != 401 {
		t.Fatalf("auth: %d", got)
	}
	s.SetReadOnly(true)
	if got := bulkPost(t, h, base, "test-context").Code; got != 403 {
		t.Fatalf("read only: %d", got)
	}
	if calls.Load() != 0 {
		t.Fatalf("rejected requests made %d upstream calls", calls.Load())
	}
}
