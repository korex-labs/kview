package console

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"k8s.io/cli-runtime/pkg/genericiooptions"
	"k8s.io/client-go/rest"
)

// Exercise Cobra, discovery, mapping and the real pinned SDK clients. No live config.
func observeFixture(t *testing.T, data http.HandlerFunc) *rest.Config {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" || !strings.HasPrefix(r.URL.Path, "/selected/") {
			t.Errorf("outside GET scope: %s %s", r.Method, r.URL)
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch strings.TrimPrefix(r.URL.Path, "/selected/") {
		case "api":
			_, _ = fmt.Fprint(w, `{"kind":"APIVersions","versions":["v1"]}`)
		case "apis":
			_, _ = fmt.Fprint(w, `{"kind":"APIGroupList","groups":[{"name":"apps","versions":[{"groupVersion":"apps/v1","version":"v1"}],"preferredVersion":{"groupVersion":"apps/v1","version":"v1"}}]}`)
		case "api/v1":
			_, _ = fmt.Fprint(w, `{"kind":"APIResourceList","groupVersion":"v1","resources":[{"name":"pods","singularName":"pod","kind":"Pod","namespaced":true,"verbs":["get","list"]},{"name":"events","kind":"Event","namespaced":true,"verbs":["get","list"]},{"name":"blocked","kind":"Blocked","verbs":["create"]}]}`)
		case "apis/apps/v1":
			_, _ = fmt.Fprint(w, `{"kind":"APIResourceList","groupVersion":"apps/v1","resources":[{"name":"deployments","shortNames":["deploy"],"kind":"Deployment","namespaced":true,"verbs":["get","list"]},{"name":"replicasets","kind":"ReplicaSet","namespaced":true,"verbs":["get","list"]},{"name":"statefulsets","kind":"StatefulSet","namespaced":true,"verbs":["get","list"]},{"name":"controllerrevisions","kind":"ControllerRevision","namespaced":true,"verbs":["get","list"]}]}`)
		default:
			data(w, r)
		}
	}))
	t.Cleanup(srv.Close)
	return &rest.Config{Host: srv.URL + "/selected", QPS: 100, Burst: 50}
}
func runObserve(ctx context.Context, cfg *rest.Config, line string) (string, error) {
	var b bytes.Buffer
	err := Run(ctx, cfg, "ns", "kubectl "+line, genericiooptions.IOStreams{Out: &b, ErrOut: io.Discard})
	return b.String(), err
}
func TestObserveHistory(t *testing.T) {
	const apps = "/selected/apis/apps/v1/namespaces/ns/"
	cfg := observeFixture(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case apps + "deployments/x", apps + "statefulsets/x":
			kind := "Deployment"
			if strings.Contains(r.URL.Path, "statefulsets") {
				kind = "StatefulSet"
			}
			_, _ = fmt.Fprintf(w, `{"kind":%q,"apiVersion":"apps/v1","metadata":{"name":"x","namespace":"ns","uid":"owner"},"spec":{"replicas":1,"selector":{"matchLabels":{"app":"x"}},"template":{"spec":{"containers":[{"name":"main","image":"live"}]}}}}`, kind)
		case apps + "replicasets", apps + "controllerrevisions":
			if r.URL.Query().Get("labelSelector") != "app=x" {
				t.Error("missing workload selector")
			}
			rs := strings.HasSuffix(r.URL.Path, "replicasets")
			kind := "ControllerRevisionList"
			if rs {
				kind = "ReplicaSetList"
			}
			_, _ = fmt.Fprintf(w, `{"kind":%q,"apiVersion":"apps/v1","items":[`, kind)
			for i, n := range []int{3, 1, 7} {
				if i > 0 {
					_, _ = fmt.Fprint(w, ",")
				}
				owner := "owner"
				if n == 7 {
					owner = "unrelated"
				}
				_, _ = fmt.Fprintf(w, `{"metadata":{"name":"r%d","namespace":"ns","annotations":{"deployment.kubernetes.io/revision":"%d","kubernetes.io/change-cause":"cause%d"},"ownerReferences":[{"uid":%q,"controller":true}]},`, n, n, n, owner)
				if rs {
					_, _ = fmt.Fprintf(w, `"spec":{"replicas":0,"template":{"spec":{"containers":[{"name":"main","image":"historical%d"}]}}}}`, n)
				} else {
					_, _ = fmt.Fprintf(w, `"revision":%d,"data":{"spec":{"template":{"$patch":"replace","spec":{"containers":[{"name":"main","image":"historical%d"}]}}}}}`, n, n)
				}
			}
			_, _ = fmt.Fprint(w, "]}")
		default:
			t.Errorf("unexpected path %s", r.URL)
			http.NotFound(w, r)
		}
	})
	for _, kind := range []string{"deploy", "statefulsets"} {
		line := "rollout history " + kind + "/x"
		out, err := runObserve(t.Context(), cfg, line)
		if err != nil || !strings.Contains(out, "1\tcause1\n3\tcause3") || strings.Contains(out, "cause7") {
			t.Fatalf("%s: %q %v", kind, out, err)
		}
		out, err = runObserve(t.Context(), cfg, line+" --revision=1")
		if err != nil || !strings.Contains(out, "historical1") || strings.Contains(out, "live") {
			t.Fatalf("revision: %q %v", out, err)
		}
		for _, format := range []string{"json", "yaml"} {
			out, err = runObserve(t.Context(), cfg, line+" --revision=1 -o "+format)
			if err != nil || !strings.Contains(out, "historical1") || strings.Contains(out, "live") || strings.Contains(out, "Pod Template:") || !strings.Contains(out, "apps/v1") {
				t.Fatalf("structured revision: %q %v", out, err)
			}
		}
		for _, flag := range []string{"", " -o json"} {
			if _, err = runObserve(t.Context(), cfg, line+" --revision=7"+flag); err == nil {
				t.Fatal("accepted foreign revision")
			}
		}
	}
}
func TestObserveChanges(t *testing.T) {
	for _, tc := range []struct{ line, path, want string }{{"rollout status deploy/x --revision=3", "/selected/apis/apps/v1/namespaces/ns/deployments/x", "successfully rolled out"}, {"wait --for=condition=ready pod x", "/selected/api/v1/namespaces/ns/pods/x", "condition met"}} {
		t.Run(tc.line, func(t *testing.T) {
			var calls atomic.Int32
			cfg := observeFixture(t, func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != tc.path {
					t.Errorf("wrong target %s", r.URL)
					return
				}
				generation := calls.Add(1)
				kind, version := "Deployment", "apps/v1"
				if strings.Contains(tc.path, "pods") {
					kind, version = "Pod", "v1"
				}
				_, _ = fmt.Fprintf(w, `{"kind":%q,"apiVersion":%q,"metadata":{"name":"x","uid":"same","generation":2,"annotations":{"deployment.kubernetes.io/revision":"3"}},"spec":{"replicas":1},"status":{"observedGeneration":%d,"replicas":1,"availableReplicas":1,"updatedReplicas":1,"conditions":[{"type":"Ready","status":"True"}]}}`, kind, version, generation)
			})
			out, err := runObserve(t.Context(), cfg, tc.line+" --timeout=3s")
			if err != nil || calls.Load() != 2 || !strings.Contains(out, tc.want) {
				t.Fatalf("calls %d: %s %v", calls.Load(), out, err)
			}
		})
	}
}
func TestObserveBounded(t *testing.T) {
	for _, tc := range []struct {
		line   string
		cancel bool
	}{{"wait pod/x --for=create --timeout=200ms", false}, {"rollout status deploy/x", true}} {
		t.Run(tc.line, func(t *testing.T) {
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			stopped := make(chan struct{})
			cfg := observeFixture(t, func(w http.ResponseWriter, r *http.Request) {
				if tc.cancel {
					cancel()
				}
				<-r.Context().Done()
				close(stopped)
			})
			_, err := runObserve(ctx, cfg, tc.line)
			if err == nil {
				t.Fatal("blocked GET succeeded")
			}
			select {
			case <-stopped:
			case <-time.After(time.Second):
				t.Fatal("upstream not cancelled")
			}
			if tc.cancel && !errors.Is(err, context.Canceled) {
				t.Fatalf("expected cancellation: %v", err)
			}
		})
	}
}
func TestObserveRejects(t *testing.T) {
	cfg := observeFixture(t, func(w http.ResponseWriter, r *http.Request) { t.Errorf("unexpected object request %s", r.URL) })
	for _, line := range []string{"wait blocked/x --for=create", "wait pods --for=create", "wait pod/x/log --for=create", "wait pod/x --for=condition=", "wait pod/x --for=create -A", "wait pod/x --for=create --timeout=6m", "rollout history pod/x", "rollout history deploy/x --revision=-1", "rollout status deploy/x -f file", "rollout undo deploy/x"} {
		if _, err := runObserve(t.Context(), cfg, line); err == nil {
			t.Errorf("accepted %s", line)
		}
	}
}

func TestObserveWaitOnce(t *testing.T) {
	for _, tc := range []struct {
		condition      string
		absent, wantOK bool
	}{{"create", false, true}, {"delete", true, true}, {"create", true, false}, {"delete", false, false}, {"condition=Ready=False", false, true}, {"condition=Ready", false, false}} {
		t.Run(tc.condition, func(t *testing.T) {
			var calls atomic.Int32
			cfg := observeFixture(t, func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				if tc.absent {
					w.WriteHeader(404)
					_, _ = fmt.Fprint(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"NotFound","code":404}`)
					return
				}
				_, _ = fmt.Fprint(w, `{"kind":"Pod","apiVersion":"v1","metadata":{"name":"x"},"status":{"conditions":[{"type":"Ready","status":"False"}]}}`)
			})
			_, err := runObserve(t.Context(), cfg, "wait pods/x --timeout=0 --for="+tc.condition)
			if calls.Load() != 1 || (err == nil) != tc.wantOK {
				t.Fatalf("calls %d, err %v", calls.Load(), err)
			}
		})
	}
}
