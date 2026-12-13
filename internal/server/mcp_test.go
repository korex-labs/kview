package server

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/korex-labs/kview/v5/internal/dataplane"
)

type mcpFixture struct {
	dataplane.DataPlaneManager
	calls int
}

func (f *mcpFixture) MCPSignals(ctx context.Context, c, n string) ([]dataplane.MCPSignal, dataplane.MCPScan, error) {
	f.calls++
	if _, ok := ctx.Deadline(); !ok || c != "first" || n != "one" {
		panic("invalid grant")
	}
	return []dataplane.MCPSignal{{ID: "example", Kind: "Pod", Name: "web", Rule: "test", VerifiedAt: "example-time"}}, dataplane.MCPScan{Truncated: true}, nil
}
func TestMCPGrant(t *testing.T) {
	_, mgr, _ := detailsRouter(t, http.NotFound)
	s, _ := newTestServer(t)
	s.mgr = mgr
	s.dp = dataplane.NewManager(dataplane.ManagerConfig{ClusterManager: mgr})
	if _, ok := s.dp.(mcpSource); !ok {
		t.Fatal("production dataplane lacks MCP projection")
	}
	f := &mcpFixture{DataPlaneManager: s.dp}
	s.dp = f
	var b [32]byte
	rand.Read(b[:])
	key := hex.EncodeToString(b[:])
	const host = "127.0.0.1:10443"
	base := s.Router()
	if _, err := s.WithMCP(base, "0.0.0.0:10443", "first", "one", strings.NewReader(key)); err == nil {
		t.Fatal("public listener")
	}
	if _, err := s.WithMCP(base, host, "first", "", strings.NewReader(key)); err == nil {
		t.Fatal("empty namespace")
	}
	h, err := s.WithMCP(base, host, "first", "one", strings.NewReader(key))
	if err != nil {
		t.Fatal(err)
	}
	const list = `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_signals","arguments":{"context":"first","namespace":"one"}}}`
	request := func(body, auth, origin string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("POST", "http://"+host+"/mcp", strings.NewReader(body))
		r.RemoteAddr = "127.0.0.1:4000"
		r.Header.Set("Authorization", "Bearer "+auth)
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Accept", "application/json, text/event-stream")
		if origin != "" {
			r.Header.Set("Origin", origin)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	if request(list, s.token, "").Code != 401 || request(list, key, "http://localhost").Code != 403 {
		t.Fatal("authority confusion")
	}
	for _, msg := range []string{strings.Replace(list, "first", "second", 1), strings.Replace(list, "one", "two", 1), strings.Replace(list, "list_signals", "console", 1)} {
		w := request(msg, key, "")
		if !strings.Contains(w.Body.String(), "-32602") {
			t.Fatal("invalid scope or tool accepted")
		}
	}
	for method, want := range map[string]string{"initialize": mcpProtocol, "tools/list": "signal_details", "ping": "result"} {
		w := request(`{"jsonrpc":"2.0","id":2,"method":"`+method+`","params":{}}`, key, "")
		if w.Code != 200 || !strings.Contains(w.Body.String(), want) {
			t.Fatal(method)
		}
	}
	if request(`{"jsonrpc":"2.0","method":"notifications/initialized"}`, key, "").Code != 202 || f.calls != 0 {
		t.Fatal("unexpected read")
	}
	readTool := func(body string) map[string]any {
		t.Helper()
		w := request(body, key, "")
		var result struct {
			Result struct{ Content []struct{ Text string } }
		}
		var data map[string]any
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &result) != nil || len(result.Result.Content) != 1 || json.Unmarshal([]byte(result.Result.Content[0].Text), &data) != nil {
			t.Fatal("missing tool response")
		}
		return data
	}
	info := readTool(`{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"connection_info","arguments":{}}}`)
	if info["context"] != "first" || info["namespace"] != "one" || info["expiresAt"] == nil || f.calls != 0 || len(info) != 4 {
		t.Fatal("scope discovery")
	}
	summary := strings.Replace(list, "list_signals", "signal_summary", 1)
	if !strings.Contains(request(strings.Replace(summary, "one", "two", 1), key, "").Body.String(), "-32602") || f.calls != 0 {
		t.Fatal("summary scope bypass")
	}
	data := readTool(summary)
	if data["truncated"] != true || data["sampleSize"] != float64(1) || data["byKind"].(map[string]any)["Pod"] != float64(1) || data["signals"] != nil || f.calls != 1 {
		t.Fatal("summary sample")
	}
	w := request(list, key, "")
	if !strings.Contains(w.Body.String(), "example") || strings.Contains(w.Body.String(), "example-time") {
		t.Fatal("list projection")
	}
	detail := strings.Replace(strings.Replace(list, "list_signals", "signal_details", 1), `"one"`, `"one","id":"example"`, 1)
	if !strings.Contains(request(detail, key, "").Body.String(), "example-time") || f.calls != 3 {
		t.Fatal("detail projection")
	}
	var replacement [32]byte
	rand.Read(replacement[:])
	h, err = s.WithMCP(base, host, "first", "one", strings.NewReader(hex.EncodeToString(replacement[:])))
	if err != nil || request(list, key, "").Code != 401 || f.calls != 3 {
		t.Fatal("old grant accepted")
	}
}
