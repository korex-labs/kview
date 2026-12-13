package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/korex-labs/kview/v5/internal/dataplane"
)

const (
	settingsOrigin = "http://127.0.0.1:10443"
	settingsPath   = "/api/mcp/access"
)

type settingsSource struct {
	dataplane.DataPlaneManager
	reads [][2]string
}

var _ mcpSource = (*settingsSource)(nil)

func (s *settingsSource) MCPSignals(_ context.Context, c, ns string) ([]dataplane.MCPSignal, dataplane.MCPScan, error) {
	s.reads = append(s.reads, [2]string{c, ns})
	return []dataplane.MCPSignal{{ID: "fixture-signal", Kind: "Pod", Name: "web"}}, dataplane.MCPScan{}, nil
}

type settingsClient struct {
	h      http.Handler
	token  string
	source *settingsSource
}

func newSettingsClient(t *testing.T) settingsClient {
	t.Helper()
	_, mgr, _ := detailsRouter(t, func(w http.ResponseWriter, r *http.Request) {
		t.Error("unexpected cluster request")
		w.WriteHeader(http.StatusForbidden)
	})
	s, _ := newTestServer(t)
	s.mgr = mgr
	source := &settingsSource{DataPlaneManager: s.dp}
	s.dp = source
	h, err := s.WithMCP(s.Router(), "127.0.0.1:10443", "", "", nil)
	if err != nil {
		t.Fatal(err)
	}
	return settingsClient{h, s.token, source}
}

func (c settingsClient) request(t *testing.T, method, path, token, origin string, body any, want int) string {
	t.Helper()
	var payload string
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		payload = string(b)
	}
	r := httptest.NewRequest(method, settingsOrigin+path, strings.NewReader(payload))
	r.RemoteAddr = "127.0.0.1:4000"
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("Accept", "application/json, text/event-stream")
	if token != "" {
		r.Header.Set("Authorization", "Bearer "+token)
	}
	if origin != "" {
		r.Header.Set("Origin", origin)
	}
	w := httptest.NewRecorder()
	c.h.ServeHTTP(w, r)
	if w.Code != want {
		t.Fatalf("%s %s: status %d, want %d", method, path, w.Code, want)
	}
	return w.Body.String()
}

type settingsScope struct {
	AllContexts   bool     `json:"allContexts"`
	Contexts      []string `json:"contexts"`
	AllNamespaces bool     `json:"allNamespaces"`
	Namespaces    []string `json:"namespaces"`
}

func (s settingsScope) payload() mcpObject {
	return mcpObject{"allContexts": s.AllContexts, "contexts": s.Contexts,
		"allNamespaces": s.AllNamespaces, "namespaces": s.Namespaces, "durationMinutes": 15}
}

type settingsState struct {
	Available         bool
	Endpoint          string
	AvailableContexts []string
	Grant             *struct {
		settingsScope
		ID, ExpiresAt string
	}
	Key string
}

func (c settingsClient) ui(t *testing.T, method string, body any, secret string) settingsState {
	t.Helper()
	raw := c.request(t, method, settingsPath, c.token, settingsOrigin, body, 200)
	var state settingsState
	if json.Unmarshal([]byte(raw), &state) != nil || !state.Available || state.Endpoint == "" {
		t.Fatal("invalid MCP settings response")
	}
	if method != "POST" && (strings.Contains(raw, `"key"`) || (secret != "" && strings.Contains(raw, secret))) {
		t.Fatal("MCP key disclosed outside grant creation")
	}
	return state
}

func signalCall(args mcpObject) mcpObject {
	return mcpObject{"jsonrpc": "2.0", "id": 1, "method": "tools/call",
		"params": mcpObject{"name": "list_signals", "arguments": args}}
}

func (c settingsClient) checkPair(t *testing.T, key string, args mcpObject, allowed bool) {
	t.Helper()
	before := len(c.source.reads)
	raw := c.request(t, "POST", "/mcp", key, "", signalCall(args), 200)
	var rpc struct {
		Error  *struct{ Code int }
		Result *struct{ Content []struct{ Text string } }
	}
	if json.Unmarshal([]byte(raw), &rpc) != nil {
		t.Fatal("invalid JSON-RPC response")
	}
	reads := c.source.reads[before:]
	if !allowed {
		if rpc.Error == nil || rpc.Error.Code != -32602 || rpc.Result != nil || len(reads) != 0 {
			t.Fatalf("expected invalid params without reads for %v, reads %v", args, reads)
		}
		return
	}
	want := [2]string{args["context"].(string), args["namespace"].(string)}
	if len(reads) != 1 || reads[0] != want || rpc.Error != nil || rpc.Result == nil || len(rpc.Result.Content) != 1 || !strings.Contains(rpc.Result.Content[0].Text, "fixture-signal") {
		t.Fatalf("expected one successful read of %v, reads %v", want, reads)
	}
}

func TestMCPSettingsScopes(t *testing.T) {
	for _, tc := range []struct {
		name  string
		scope settingsScope
	}{
		{"selected/selected", settingsScope{false, []string{"first", "second"}, false, []string{"one", "two"}}},
		{"selected/all", settingsScope{false, []string{"first", "second"}, true, []string{}}},
		{"all/selected", settingsScope{true, []string{}, false, []string{"one", "two"}}},
		{"all/all", settingsScope{true, []string{}, true, []string{}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c := newSettingsClient(t)
			initial := c.ui(t, "GET", nil, "")
			slices.Sort(initial.AvailableContexts)
			if initial.Grant != nil || !slices.Equal(initial.AvailableContexts, []string{"first", "other", "second"}) {
				t.Fatal("expected configured contexts and no initial grant")
			}
			s := tc.scope
			created := c.ui(t, "POST", s.payload(), "")
			if created.Key == "" || created.Key == c.token || created.Grant == nil || created.Grant.ID == "" || created.Grant.ExpiresAt == "" {
				t.Fatal("missing grant metadata or independent MCP key")
			}
			stored := c.ui(t, "GET", nil, created.Key)
			for _, state := range []settingsState{created, stored} {
				g := state.Grant
				if g == nil || g.ID != created.Grant.ID || g.ExpiresAt != created.Grant.ExpiresAt ||
					g.AllContexts != s.AllContexts || g.AllNamespaces != s.AllNamespaces ||
					!slices.Equal(g.Contexts, s.Contexts) || !slices.Equal(g.Namespaces, s.Namespaces) {
					t.Fatal("grant scope or metadata did not round trip")
				}
			}
			if len(c.source.reads) != 0 {
				t.Fatal("settings read signals")
			}
			for _, args := range []mcpObject{
				{}, {"context": "first"}, {"namespace": "one"},
				{"context": "", "namespace": "one"}, {"context": "first", "namespace": ""},
				{"context": "*", "namespace": "one"}, {"context": "first", "namespace": "*"},
				{"context": "missing", "namespace": "one"},
			} {
				c.checkPair(t, created.Key, args, false)
			}
			for _, ctx := range []string{"first", "second", "other"} {
				for _, ns := range []string{"one", "two", "three"} {
					allowed := (ctx != "other" || s.AllContexts) && (ns != "three" || s.AllNamespaces)
					c.checkPair(t, created.Key, mcpObject{"context": ctx, "namespace": ns}, allowed)
				}
			}
		})
	}
}

func TestMCPSettingsRejectInvalidScope(t *testing.T) {
	c := newSettingsClient(t)
	for _, scope := range []settingsScope{
		{false, []string{}, false, []string{"one"}},
		{false, []string{"first"}, false, []string{}},
		{false, []string{"first", "missing"}, true, []string{}},
		{true, []string{"first"}, true, []string{}},
		{true, []string{}, true, []string{"one"}},
	} {
		c.request(t, "POST", settingsPath, c.token, settingsOrigin, scope.payload(), 400)
		if c.ui(t, "GET", nil, "").Grant != nil || len(c.source.reads) != 0 {
			t.Fatalf("invalid scope had side effects: %v", scope)
		}
	}
}

func TestMCPSettingsAuthorityAndRevocation(t *testing.T) {
	c := newSettingsClient(t)
	payload := settingsScope{false, []string{"first"}, false, []string{"one"}}.payload()
	const foreign = "http://127.0.0.1:10444"
	c.request(t, "GET", settingsPath, "", settingsOrigin, nil, 401)
	c.request(t, "POST", settingsPath, "", settingsOrigin, payload, 401)
	c.request(t, "POST", settingsPath, c.token, foreign, payload, 403)
	created := c.ui(t, "POST", payload, "")
	if created.Grant == nil || created.Key == "" {
		t.Fatal("expected active grant")
	}
	key := created.Key
	revoke := mcpObject{"id": created.Grant.ID}
	args := mcpObject{"context": "first", "namespace": "one"}
	call := signalCall(args)
	c.request(t, "GET", settingsPath, key, settingsOrigin, nil, 401)
	c.request(t, "POST", "/mcp", c.token, "", call, 401)
	c.request(t, "POST", "/mcp", key, settingsOrigin, call, 403)
	c.request(t, "POST", settingsPath, c.token, settingsOrigin, payload, 409)
	c.request(t, "DELETE", settingsPath, key, settingsOrigin, revoke, 401)
	c.request(t, "DELETE", settingsPath, c.token, foreign, revoke, 403)
	c.request(t, "DELETE", settingsPath, c.token, settingsOrigin, mcpObject{"id": "stale"}, 409)
	if len(c.source.reads) != 0 {
		t.Fatal("rejected requests read signals")
	}
	c.checkPair(t, key, args, true)
	if c.ui(t, "DELETE", revoke, key).Grant != nil || c.ui(t, "GET", nil, key).Grant != nil {
		t.Fatal("revoked grant still visible")
	}
	c.request(t, "POST", "/mcp", key, "", call, 401)
	if len(c.source.reads) != 1 {
		t.Fatal("unexpected read after revocation")
	}
}
