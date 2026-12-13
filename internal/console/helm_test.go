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

func TestHelmConsole(t *testing.T) {
	secrets := fake.NewSimpleClientset().CoreV1().Secrets("demo")
	db := storage.Init(driver.NewSecrets(secrets))
	for _, rev := range []int{2, 1} {
		r := &release.Release{Name: "app", Namespace: "demo", Version: rev, Info: &release.Info{Status: "deployed"}, Manifest: "not a resource to fetch", Config: map[string]any{"image": fmt.Sprintf("v%d", rev)}}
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
		{"helm list", "owner=helm", "", true},
		{"helm status app", "name=app,owner=helm", "", true},
		{"helm history app", "name=app,owner=helm", "", true},
		{"helm get values app", "name=app,owner=helm", "", true},
	} {
		t.Run(tt.line, func(t *testing.T) {
			requests := 0
			srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				requests++
				if r.Method != "GET" || r.URL.Path != "/proxy/api/v1/namespaces/demo/secrets" || len(r.URL.Query()) != 1 || r.URL.Query().Get("labelSelector") != tt.selector || r.Header.Get("Authorization") != "Bearer fixture-token" {
					t.Errorf("unexpected request: %s %s", r.Method, r.URL)
				}
				w.Header().Set("Content-Type", "application/json")
				if tt.forbidden {
					w.WriteHeader(403)
					fmt.Fprint(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Forbidden","code":403,"message":"private server detail"}`)
					return
				}
				items, err := secrets.List(r.Context(), metav1.ListOptions{LabelSelector: tt.selector})
				if err != nil {
					t.Error(err)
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
	compressed := func(size int) string {
		var b bytes.Buffer
		z := gzip.NewWriter(&b)
		if _, err := z.Write([]byte(valid + strings.Repeat(" ", size-len(valid)))); err != nil {
			t.Fatal(err)
		}
		if err := z.Close(); err != nil {
			t.Fatal(err)
		}
		return item(b.Bytes())
	}
	one := item([]byte(valid))
	half := compressed(helmDecodedLimit / 2)
	for _, tc := range []struct {
		name, items, want string
		wire              int
	}{
		{"exact response", one, "", helmResponseLimit},
		{"large response", one, "8 MiB", helmResponseLimit + 1},
		{"exact decoded", half + "," + half, "", 0},
		{"large decoded", half + "," + compressed(helmDecodedLimit/2+1), "32 MiB", 0},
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
			err := Run(context.Background(), &rest.Config{Host: srv.URL}, "demo", "helm list", genericiooptions.IOStreams{Out: &out, ErrOut: &out})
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

func TestHelmRejectsBeforeIO(t *testing.T) {
	for _, line := range []string{
		"h status", "helm history app extra", "h get values", "helm get manifest app", "h list app",
		"h --namespace=other list", "helm list -A", "helm list -n other", "helm list --kubeconfig=/etc/config",
		"helm list --kube-context=x", "helm install name chart", "helm status ../name", "helm list -o template", "helm get values app --all",
	} {
		if err := Run(context.Background(), nil, "demo", line, genericiooptions.IOStreams{}); err == nil {
			t.Error(line)
		}
	}
}
