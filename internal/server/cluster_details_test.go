package server

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/korex-labs/kview/v5/internal/cluster"
)

func detailsRouter(t *testing.T, upstream http.HandlerFunc) (http.Handler, *cluster.Manager, string) {
	t.Helper()
	api := httptest.NewTLSServer(upstream)
	t.Cleanup(api.Close)
	server := strings.Replace(api.URL, "https://", "https://private:secret@", 1)
	config := fmt.Sprintf(`apiVersion: v1
kind: Config
current-context: other
clusters:
- name: shared
  cluster:
    server: "%s/private?key=secret#fragment"
    insecure-skip-tls-verify: true
- name: unrelated
  cluster: {server: "https://unrelated.invalid"}
contexts:
- name: first
  context: {cluster: shared, user: reader, namespace: one}
- name: second
  context: {cluster: shared, user: writer, namespace: two}
- name: other
  context: {cluster: unrelated, user: plugin}
users:
- name: reader
  user: {token: secret-reader}
- name: writer
  user: {token: secret-writer}
- name: plugin
  user:
    exec:
      command: /private/secret
      args: [secret-arg]
      apiVersion: client.authentication.k8s.io/v1
      interactiveMode: Never
`, server)
	path := filepath.Join(t.TempDir(), "secret-config")
	if err := os.WriteFile(path, []byte(config), 0600); err != nil {
		t.Fatal(err)
	}
	mgr, err := cluster.NewManagerWithLoggerAndConfig(discardLogger{}, path)
	if err != nil {
		t.Fatal(err)
	}
	s, _ := newTestServer(t)
	s.mgr = mgr
	return s.Router(), mgr, api.URL
}

func requestDetails(ctx context.Context, h http.Handler, names ...string) *httptest.ResponseRecorder {
	r := httptest.NewRequestWithContext(ctx, http.MethodGet, "/api/cluster/details", nil)
	r.Header.Set("Authorization", "Bearer "+testToken)
	for _, name := range names {
		r.Header.Add("X-Kview-Context", name)
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func checkDetails(t *testing.T, w *httptest.ResponseRecorder, want map[string]string) {
	t.Helper()
	var got map[string]any
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &got) != nil || len(got) != 9 {
		t.Fatalf("unexpected response %d: %s", w.Code, w.Body)
	}
	stamp, _ := got["checkedAt"].(string)
	if _, err := time.Parse(time.RFC3339, stamp); err != nil {
		t.Fatal(err)
	}
	for key, value := range want {
		if got[key] != value {
			t.Errorf("%s: got %v, want %q", key, got[key], value)
		}
	}
}

func TestClusterDetailsExplicitContext(t *testing.T) {
	h, _, _ := detailsRouter(t, func(http.ResponseWriter, *http.Request) { t.Error("unexpected probe") })
	for _, names := range [][]string{nil, {"  "}, {"first", "second"}, {"missing-secret"}} {
		w := requestDetails(t.Context(), h, names...)
		want := 400
		if len(names) == 1 && names[0] == "missing-secret" {
			want = 404
		}
		if w.Code != want || strings.Contains(w.Body.String(), "secret") {
			t.Errorf("%d: %s", w.Code, w.Body)
		}
	}
	checkDetails(t, requestDetails(t.Context(), h, "other"), map[string]string{"context": "other", "cluster": "unrelated", "user": "plugin", "namespace": "", "endpoint": "https://unrelated.invalid", "authType": "exec", "status": "unknown", "version": ""})
}

func TestClusterDetailsSwitchInFlight(t *testing.T) {
	started, release := make(chan struct{}), make(chan struct{})
	h, mgr, origin := detailsRouter(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" || r.RequestURI != "/private/version" {
			t.Errorf("unexpected request %s %s", r.Method, r.RequestURI)
		}
		switch r.Header.Get("Authorization") {
		case "Bearer secret-reader":
			close(started)
			select {
			case <-release:
			case <-r.Context().Done():
				return
			}
			_, _ = fmt.Fprint(w, `{"gitVersion":"v1.32.1","extra":"secret"}`)
		case "Bearer secret-writer":
			http.Error(w, "secret", http.StatusForbidden)
		default:
			t.Error("wrong credentials")
		}
	})
	first := make(chan *httptest.ResponseRecorder, 1)
	go func() { first <- requestDetails(t.Context(), h, "first") }()
	select {
	case <-started:
	case <-time.After(5 * time.Second):
		t.Fatal("first probe not received")
	}
	if err := mgr.SetActiveContext("second"); err != nil {
		t.Fatal(err)
	}
	second := requestDetails(t.Context(), h, "second")
	close(release)
	checkDetails(t, second, map[string]string{"context": "second", "cluster": "shared", "user": "writer", "namespace": "two", "endpoint": origin, "authType": "token", "status": "forbidden", "version": ""})
	checkDetails(t, <-first, map[string]string{"context": "first", "cluster": "shared", "user": "reader", "namespace": "one", "endpoint": origin, "authType": "token", "status": "reachable", "version": "v1.32.1"})
}

func TestClusterDetailsProbeFailures(t *testing.T) {
	for _, tc := range []struct {
		name         string
		code         int
		body, status string
	}{
		{"redirect", 302, "secret", "unavailable"},
		{"denied", 401, "secret", "forbidden"},
		{"offline", 503, "secret", "unavailable"},
		{"invalid", 200, `{"gitVersion":"/private/secret"}`, "unknown"},
		{"oversize", 200, `{"gitVersion":"v1.32.1"}` + strings.Repeat(" ", 16384), "unknown"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h, _, _ := detailsRouter(t, func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/private/version" {
					t.Error("followed redirect")
					return
				}
				w.Header().Set("Location", "/secret")
				w.WriteHeader(tc.code)
				_, _ = fmt.Fprint(w, tc.body)
			})
			w := requestDetails(t.Context(), h, "first")
			checkDetails(t, w, map[string]string{"status": tc.status, "version": ""})
			if strings.Contains(w.Body.String(), "secret") {
				t.Fatal("leaked upstream data")
			}
		})
	}
}

func TestClusterDetailsCancellation(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	stopped := make(chan struct{})
	h, _, _ := detailsRouter(t, func(w http.ResponseWriter, r *http.Request) {
		cancel()
		<-r.Context().Done()
		close(stopped)
	})
	done := make(chan struct{})
	go func() { requestDetails(ctx, h, "first"); close(done) }()
	deadline := time.After(2 * time.Second)
	for _, ch := range []chan struct{}{done, stopped} {
		select {
		case <-ch:
		case <-deadline:
			t.Fatal("probe did not honor cancellation")
		}
	}
}
