package server

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/korex-labs/kview/v5/internal/cluster"
	"k8s.io/streaming/pkg/httpstream/spdy"
)

func TestPortForwardConflict(t *testing.T) {
	upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.Contains(r.URL.Path, "denied") {
			http.Error(w, "address already in use", http.StatusForbidden)
			return
		}
		w.Header().Set("X-Stream-Protocol-Version", "portforward.k8s.io")
		conn := spdy.NewResponseUpgrader().UpgradeResponse(w, r, nil)
		if conn != nil {
			<-conn.CloseChan()
		}
	}))
	t.Cleanup(upstream.Close)
	cfg := strings.Replace(minimalKubeconfig, "https://127.0.0.1:16443", upstream.URL+"\n    insecure-skip-tls-verify: true", 1)
	cfg = strings.Replace(cfg, "current-context:", "- context:\n    cluster: test-cluster\n    user: test-user\n  name: second\ncurrent-context:", 1)
	path := filepath.Join(t.TempDir(), "config")
	if err := os.WriteFile(path, []byte(cfg), 0600); err != nil {
		t.Fatal(err)
	}
	mgr, err := cluster.NewManagerWithLoggerAndConfig(discardLogger{}, path)
	if err != nil {
		t.Fatal(err)
	}
	s, h := newTestServer(t)
	s.mgr = mgr
	start := func(ctx, token, body string) *httptest.ResponseRecorder {
		return doReqWithHeader(t, h, "POST", "/api/sessions/portforward", map[string]string{"Authorization": "Bearer " + token, "X-Kview-Context": ctx}, []byte(body))
	}
	forward := func(ctx, body string) int {
		w := start(ctx, testToken, body)
		if w.Code != 200 {
			t.Fatalf("start: %d %s", w.Code, w.Body)
		}
		var res struct {
			LocalPort int
			Item      struct{ ID, TargetCluster string }
		}
		if err := json.Unmarshal(w.Body.Bytes(), &res); err != nil || res.LocalPort == 0 || res.Item.TargetCluster != ctx {
			t.Fatalf("bad forward: %s", w.Body)
		}
		t.Cleanup(func() { _ = s.sessions.Stop(t.Context(), res.Item.ID) })
		return res.LocalPort
	}
	port := forward("test-context", `{"namespace":"private-ns","pod":"private-pod","remotePort":80,"freePort":true}`)
	body := fmt.Sprintf(`{"namespace":"app","pod":"requested","localPort":%d,"remotePort":8080}`, port)
	for _, ctx := range []string{"test-context", "second"} {
		w := start(ctx, testToken, body)
		want := fmt.Sprintf(`{"error":{"code":"local_port_in_use","message":"Local port %d is already in use."}}`, port)
		if w.Code != 409 || strings.TrimSpace(w.Body.String()) != want {
			t.Fatalf("conflict: %d %s", w.Code, w.Body)
		}
	}
	if w := start("second", "other-token", body); w.Code != 401 {
		t.Fatalf("unauthorized: %d", w.Code)
	}
	if w := start("second", testToken, strings.Replace(body, "requested", "denied", 1)); w.Code != 500 || strings.Contains(w.Body.String(), "local_port_in_use") {
		t.Fatalf("upstream failure: %d %s", w.Code, w.Body)
	}
	if w := start("second", testToken, strings.Replace(body, `"namespace":`, `"freePort":true,"namespace":`, 1)); w.Code != 400 {
		t.Fatalf("conflicting intent: %d", w.Code)
	}
	if got := forward("second", `{"namespace":"app","pod":"requested","remotePort":8080,"freePort":true}`); got == port {
		t.Fatal("replaced original tunnel")
	}
	if w := start("second", testToken, body); w.Code != 409 {
		t.Fatalf("original no longer listening: %d", w.Code)
	}
}
