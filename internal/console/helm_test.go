package console

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	release "helm.sh/helm/v4/pkg/release/v1"
	"helm.sh/helm/v4/pkg/storage"
	"helm.sh/helm/v4/pkg/storage/driver"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/cli-runtime/pkg/genericiooptions"
	"k8s.io/client-go/kubernetes/fake"
	"k8s.io/client-go/rest"
)

func matchesHelmRequest(r *http.Request, selector string) bool {
	q := r.URL.Query()
	if q.Get("labelSelector") != selector {
		return false
	}
	if selector == "owner=helm" {
		return len(q) == 2 && q.Get("limit") == "100" && r.Header.Get("Accept") == "application/json;as=PartialObjectMetadataList;g=meta.k8s.io;v=v1"
	}
	return len(q) == 1
}

func TestHelmListPages(t *testing.T) {
	const page = `{"kind":"PartialObjectMetadataList","apiVersion":"meta.k8s.io/v1","metadata":{"resourceVersion":"42","continue":%q},"items":[{"metadata":{"namespace":"demo","name":"sh.helm.release.v1.app.v%d","labels":{"name":"app","owner":"helm","version":"%d","status":%q}}}]}`
	for _, tc := range []struct {
		name, second string
		ok           bool
	}{
		{"newest on second page", fmt.Sprintf(page, "", 10, 10, "failed"), true},
		{"duplicate", fmt.Sprintf(page, "", 2, 2, "failed"), false},
		{"loop", fmt.Sprintf(page, "a+b=", 10, 10, "failed"), false},
		{"wrong label", fmt.Sprintf(page, "", 10, 9, "failed"), false},
		{"full data", `{"kind":"SecretList","apiVersion":"v1","items":[]}`, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			calls := 0
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls++
				w.Header().Set("Content-Type", "application/json")
				if calls == 1 {
					if !matchesHelmRequest(r, "owner=helm") {
						t.Error("expected paged metadata only")
					}
					_, _ = fmt.Fprintf(w, page, "a+b=", 2, 2, "deployed")
					return
				}
				if calls != 2 || r.URL.Query().Get("continue") != "a+b=" || r.URL.Query().Get("labelSelector") != "owner=helm" || r.URL.Query().Get("limit") != "100" {
					t.Error("unexpected continuation")
					w.WriteHeader(400)
					return
				}
				_, _ = fmt.Fprint(w, tc.second)
			}))
			defer srv.Close()
			var out bytes.Buffer
			err := Run(t.Context(), &rest.Config{Host: srv.URL}, "demo", "h list --failed --max 1", genericiooptions.IOStreams{Out: &out})
			if calls != 2 || tc.ok && (err != nil || !strings.Contains(out.String(), `"revision":10`)) || !tc.ok && (err == nil || out.Len() != 0) {
				t.Fatalf("calls=%d err=%v output=%q", calls, err, out.String())
			}
		})
	}
}

func TestHelmLocalHelp(t *testing.T) {
	var out bytes.Buffer
	if err := Run(t.Context(), nil, "demo", "h help", genericiooptions.IOStreams{Out: &out}); err != nil || !strings.Contains(out.String(), "helm get hooks NAME") || !strings.Contains(out.String(), "--revision") {
		t.Fatalf("%s: %v", out.String(), err)
	}
}
func TestHelmConsole(t *testing.T) {
	secrets := fake.NewSimpleClientset().CoreV1().Secrets("demo")
	db := storage.Init(driver.NewSecrets(secrets))
	for _, rev := range []int{2, 1} {
		r := &release.Release{Name: "app", Namespace: "demo", Version: rev, Info: &release.Info{Status: "deployed", Notes: fmt.Sprintf("private notes %d", rev)},
			Manifest: fmt.Sprintf("private manifest %d", rev),
			Hooks:    []*release.Hook{{Path: "test", Manifest: fmt.Sprintf("private hook %d", rev)}}, Config: map[string]any{"image": fmt.Sprintf("v%d", rev)}}
		if err := db.Create(r); err != nil {
			t.Fatal(err)
		}
	}
	for _, tt := range []struct {
		line, selector, out string
		forbidden           bool
	}{
		{"helm list", "owner=helm", `[{"name":"app","namespace":"demo","revision":2,"status":"deployed"}]`, false},
		{"h --namespace=demo list -o=json", "owner=helm", `[{"name":"app","namespace":"demo","revision":2,"status":"deployed"}]`, false},
		{"helm -n demo status app", "name=app,owner=helm", `{"name":"app","namespace":"demo","revision":2,"status":"deployed"}`, false},
		{"helm history app", "name=app,owner=helm", `[{"name":"app","namespace":"demo","revision":1,"status":"deployed"},{"name":"app","namespace":"demo","revision":2,"status":"deployed"}]`, false},
		{"helm get values app -o yaml", "name=app,owner=helm", "image: v2", false},
		{"h list -qrf ^app$ --deployed -m 1 --offset 0", "owner=helm", `["app"]`, false},
		{"h list --pending --failed", "owner=helm", `[]`, false},
		{"h list --offset=1", "owner=helm", `[]`, false},
		{"helm status app --revision=1", "name=app,owner=helm", `{"name":"app","namespace":"demo","revision":1,"status":"deployed"}`, false},
		{"h history app --max 1", "name=app,owner=helm", `[{"name":"app","namespace":"demo","revision":2,"status":"deployed"}]`, false},
		{"h get values app --revision 1", "name=app,owner=helm", `{"image":"v1"}`, false},
		{"helm --revision 1 get manifest app", "name=app,owner=helm", "private manifest 1", false},
		{"h get notes app", "name=app,owner=helm", "private notes 2", false},
		{"h get hooks app --revision=1", "name=app,owner=helm", "---\n# Source: test\nprivate hook 1", false},
		{"h compare values app --from 1 --to 2", "name=app,owner=helm", `{"from":1,"to":2,"added":0,"removed":0,"changed":1}`, false},
		{"h get hooks app", "name=app,owner=helm", "", true},
		{"helm list", "owner=helm", "", true},
		{"helm status app", "name=app,owner=helm", "", true},
		{"helm history app", "name=app,owner=helm", "", true},
		{"helm get values app", "name=app,owner=helm", "", true},
	} {
		t.Run(tt.line, func(t *testing.T) {
			requests := 0
			srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				requests++
				if r.Method != "GET" || r.URL.Path != "/proxy/api/v1/namespaces/demo/secrets" || !matchesHelmRequest(r, tt.selector) || r.Header.Get("Authorization") != "Bearer fixture-token" {
					t.Errorf("unexpected request: %s %s", r.Method, r.URL)
				}
				w.Header().Set("Content-Type", "application/json")
				if tt.forbidden {
					w.WriteHeader(403)
					_, _ = fmt.Fprint(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Forbidden","code":403,"message":"private server detail"}`)
					return
				}
				items, err := secrets.List(r.Context(), metav1.ListOptions{LabelSelector: tt.selector})
				if err != nil {
					t.Error(err)
					return
				}
				if tt.selector == "owner=helm" {
					list := metav1.PartialObjectMetadataList{TypeMeta: metav1.TypeMeta{Kind: "PartialObjectMetadataList", APIVersion: "meta.k8s.io/v1"}}
					for _, secret := range items.Items {
						list.Items = append(list.Items, metav1.PartialObjectMetadata{ObjectMeta: secret.ObjectMeta})
					}
					if err := json.NewEncoder(w).Encode(list); err != nil {
						t.Error(err)
					}
					return
				}
				items.TypeMeta = metav1.TypeMeta{Kind: "SecretList", APIVersion: "v1"}
				if err = json.NewEncoder(w).Encode(items); err != nil {
					t.Error(err)
				}
			}))
			defer srv.Close()
			cfg := &rest.Config{Host: srv.URL + "/proxy", BearerToken: "fixture-token", TLSClientConfig: rest.TLSClientConfig{Insecure: true}}
			var out bytes.Buffer
			err := Run(context.Background(), cfg, "demo", tt.line, genericiooptions.IOStreams{Out: &out, ErrOut: &out})
			if tt.forbidden {
				if err == nil || err.Error() != "forbidden: cannot list release Secrets in selected namespace" {
					t.Fatal(err)
				}
			} else if err != nil {
				t.Fatal(err)
			}
			if requests != 1 || strings.TrimSpace(out.String()) != tt.out {
				t.Fatalf("requests=%d output=%q", requests, out.String())
			}
		})
	}
}

func TestHelmStorageLimits(t *testing.T) {
	const valid = `{"name":"app","namespace":"demo","version":1,"info":{"status":"deployed"}}`
	item := func(raw []byte) string {
		encoded := base64.StdEncoding.EncodeToString(raw)
		return `{"data":{"release":"` + base64.StdEncoding.EncodeToString([]byte(encoded)) + `"}}`
	}
	compressed := func(size int, revision string) string {
		var b bytes.Buffer
		z := gzip.NewWriter(&b)
		if _, err := z.Write([]byte(strings.Replace(valid, `"version":1`, `"version":`+revision, 1) + strings.Repeat(" ", size-len(valid)))); err != nil {
			t.Fatal(err)
		}
		if err := z.Close(); err != nil {
			t.Fatal(err)
		}
		return item(b.Bytes())
	}
	one := item([]byte(valid))
	half := compressed(helmDecodedLimit/2, "1")
	for _, tc := range []struct {
		name, items, want string
		wire              int
	}{
		{"exact response", one, "", helmResponseLimit},
		{"duplicate revision", one + "," + one, "invalid Helm", 0},
		{"large response", one, "8 MiB", helmResponseLimit + 1},
		{"exact decoded", half + "," + compressed(helmDecodedLimit/2, "2"), "", 0},
		{"large decoded", half + "," + compressed(helmDecodedLimit/2+1, "2"), "32 MiB", 0},
		{"SDK skipped invalid JSON", one + "," + item([]byte(`not json`)), "invalid Helm", 0},
		{"bad gzip", one + "," + item([]byte{31, 139, 8, 1}), "invalid Helm", 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			body := `{"apiVersion":"v1","kind":"SecretList","items":[` + tc.items + `]}`
			if tc.wire > 0 {
				body += strings.Repeat(" ", tc.wire-len(body))
			}
			t.Logf("response bytes=%d", len(body))
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				w.(http.Flusher).Flush()
				_, _ = fmt.Fprint(w, body)
			}))
			defer srv.Close()
			var out bytes.Buffer
			err := Run(context.Background(), &rest.Config{Host: srv.URL}, "demo", "helm history app", genericiooptions.IOStreams{Out: &out, ErrOut: &out})
			if tc.want == "" {
				if err != nil || !strings.Contains(out.String(), `"app"`) {
					t.Fatalf("valid boundary rejected: %v", err)
				}
				return
			}
			if err == nil || !strings.Contains(err.Error(), tc.want) || out.Len() != 0 {
				t.Fatalf("err=%v output bytes=%d", err, out.Len())
			}
		})
	}
}

func TestHelmStorageCancel(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.(http.Flusher).Flush()
		cancel()
		select {
		case <-r.Context().Done():
		case <-time.After(3 * time.Second):
			t.Error("request not cancelled")
		}
	}))
	defer srv.Close()
	var out bytes.Buffer
	err := Run(ctx, &rest.Config{Host: srv.URL}, "demo", "helm list", genericiooptions.IOStreams{Out: &out, ErrOut: &out})
	if !errors.Is(err, context.Canceled) || out.Len() != 0 {
		t.Fatalf("err=%v output bytes=%d", err, out.Len())
	}
}

func TestHelmMissingRevisionAndUnsafeText(t *testing.T) {
	raw := `{"name":"app","namespace":"demo","version":2,"info":{"status":"deployed","notes":"private\u001b[0m"},"manifest":"private","hooks":[{"manifest":"private"},null]}`
	encoded := base64.StdEncoding.EncodeToString([]byte(raw))
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = fmt.Fprintf(w, `{"apiVersion":"v1","kind":"SecretList","items":[{"data":{"release":%q}}]}`, base64.StdEncoding.EncodeToString([]byte(encoded)))
	}))
	defer srv.Close()
	for _, line := range []string{
		"h get notes app", "h get hooks app", "h status app --revision 1",
		"h get manifest app --revision 1", "h compare values app --from 2 --to 3",
	} {
		var out bytes.Buffer
		err := Run(context.Background(), &rest.Config{Host: srv.URL}, "demo", line, genericiooptions.IOStreams{Out: &out, ErrOut: &out})
		if err == nil || out.Len() != 0 || strings.Contains(err.Error(), "private") {
			t.Fatalf("%s: expected safe failure with no output", line)
		}
		if (strings.Contains(line, "--revision") || strings.Contains(line, "--to")) && err.Error() != "helm revision not found" {
			t.Fatalf("%s: %v", line, err)
		}
	}
}

func TestHelmComparisonBounds(t *testing.T) {
	a := &release.Release{Version: 4, Config: map[string]any{"removed": nil, "nested": []any{1, 2}}}
	b := &release.Release{Version: 5, Config: map[string]any{"added": nil, "nested": []any{2, 1}}}
	got, err := compareHelmValues(context.Background(), a, b)
	if err != nil || got != (helmComparison{From: 4, To: 5, Added: 1, Removed: 1, Changed: 1}) {
		t.Fatalf("comparison: %+v %v", got, err)
	}
	a.Config = nil
	b.Config = map[string]any{"private": make([]any, 9997)}
	if _, err := compareHelmValues(context.Background(), a, b); err != nil {
		t.Fatal(err)
	}
	var deep any
	for range 65 {
		deep = []any{deep}
	}
	for _, value := range []any{make([]any, 9998), deep, float64(1 << 53)} {
		b.Config["private"] = value
		if _, err := compareHelmValues(context.Background(), a, b); err == nil || strings.Contains(err.Error(), "private") {
			t.Fatal("expected sanitized comparison limit error")
		}
	}
}

func TestHelmRejectsBeforeIO(t *testing.T) {
	for _, line := range []string{
		"h list -test.v", "h status", "helm history app extra", "h get values", "helm get manifest", "h list app",
		"h get notes app -o json", "h get hooks app --revision 0", "h list --revision 1", "h history app -m 2",
		"h list --max 0", "h list --offset -1", "h list -f [", "h status app --short=false", "h list -n other -n demo",
		"h status app --revision -1", "h status app --revision 0x1", "h status app --revision 1 --revision 2",
		"h compare values app --from 1", "h compare values app --from 1 --to 1", "h get values app --to 2",
		"h --namespace=other list", "helm list -A", "helm list -n other", "helm list --kubeconfig=/etc/config",
		"helm list --kube-context=x", "helm install name chart", "helm status ../name", "helm list -o template", "helm get values app --all",
	} {
		if err := Run(context.Background(), nil, "demo", line, genericiooptions.IOStreams{}); err == nil {
			t.Error(line)
		}
	}
}
