package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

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

func (s settingsScope) rules() []mcpRule {
	names := s.Contexts
	if s.AllContexts && len(names) == 0 {
		names = []string{"first", "other", "second"}
	}
	var rules []mcpRule
	for _, name := range names {
		rules = append(rules, mcpRule{Context: name, AllNamespaces: s.AllNamespaces, Namespaces: s.Namespaces})
	}
	return rules
}
func (s settingsScope) payload() mcpObject {
	return mcpObject{"allContexts": s.AllContexts, "rules": s.rules(), "durationMinutes": 15}
}

type settingsState struct {
	Available         bool
	Endpoint          string
	AvailableContexts []string
	CreatedID         string
	Grants            []struct {
		Label string
		mcpScope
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
			if len(initial.Grants) != 0 || !slices.Equal(initial.AvailableContexts, []string{"first", "other", "second"}) {
				t.Fatal("expected configured contexts and no initial grant")
			}
			s := tc.scope
			created := c.ui(t, "POST", s.payload(), "")
			if created.Key == "" || created.Key == c.token || len(created.Grants) != 1 || created.Grants[0].ID != created.CreatedID || created.Grants[0].ExpiresAt == "" {
				t.Fatal("missing grant metadata or independent MCP key")
			}
			stored := c.ui(t, "GET", nil, created.Key)
			for _, state := range []settingsState{created, stored} {
				if len(state.Grants) != 1 {
					t.Fatal("wrong grant count")
				}
				g := state.Grants[0]
				if g.ID != created.CreatedID || g.ExpiresAt != created.Grants[0].ExpiresAt ||
					g.AllContexts != s.AllContexts || !reflect.DeepEqual(g.Rules, s.rules()) {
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

func (s *settingsSource) MCPNamespaces(_ context.Context, name string, allowed func(string) bool) ([]string, string, bool, error) {
	ns := map[string]string{"first": "shop", "second": "billing"}[name]
	names := []string{}
	if ns != "" && allowed(ns) {
		names = append(names, ns)
	}
	return names, "workload-cache", false, nil
}

func TestMCPNamespaceOptions(t *testing.T) {
	c := newSettingsClient(t)
	const path = "/api/mcp/namespaces"
	c.request(t, "GET", path, "", settingsOrigin, nil, 401)
	c.request(t, "GET", path, c.token, settingsOrigin, nil, 400)
	for _, tc := range []struct {
		names  []string
		status int
		want   string
	}{{[]string{"first"}, 200, "shop"}, {[]string{"second"}, 200, "billing"}, {[]string{"missing"}, 404, ""}, {[]string{"first", "second"}, 400, ""}} {
		r := httptest.NewRequest("GET", settingsOrigin+path, nil)
		r.RemoteAddr = "127.0.0.1:4000"
		r.Header.Set("Authorization", "Bearer "+c.token)
		for _, name := range tc.names {
			r.Header.Add("X-Kview-Context", name)
		}
		w := httptest.NewRecorder()
		c.h.ServeHTTP(w, r)
		if w.Code != tc.status {
			t.Fatal("wrong namespace inventory status")
		}
		if tc.status == 200 {
			var result struct {
				Context    string
				Namespaces []string
			}
			if json.Unmarshal(w.Body.Bytes(), &result) != nil || result.Context != tc.names[0] || !slices.Equal(result.Namespaces, []string{tc.want}) {
				t.Fatal("context inventory mixed")
			}
		}
	}
}

func TestMCPContextSpecificRules(t *testing.T) {
	c := newSettingsClient(t)
	rules := []mcpRule{{"first", false, []string{"shop"}}, {"second", false, []string{"billing"}}, {"other", true, []string{}}}
	payload := mcpObject{"rules": rules, "durationMinutes": 60, "allContexts": true}
	key := c.ui(t, "POST", payload, "").Key
	for _, pair := range []struct {
		name, ns string
		ok       bool
	}{{"first", "shop", true}, {"first", "billing", false}, {"second", "shop", false}, {"second", "billing", true}, {"other", "shop", true}, {"other", "elsewhere", true}} {
		c.checkPair(t, key, mcpObject{"context": pair.name, "namespace": pair.ns}, pair.ok)
	}
	for _, bad := range [][]mcpRule{rules[:2], {rules[0], rules[0], rules[2]}, {rules[0], rules[1], {"other", false, nil}}} {
		payload["rules"] = bad
		c.request(t, "POST", settingsPath, c.token, settingsOrigin, payload, 400)
	}
	payload["rules"] = rules
	payload["persistent"] = true
	c.request(t, "POST", settingsPath, c.token, settingsOrigin, payload, 503)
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
		if len(c.ui(t, "GET", nil, "").Grants) != 0 || len(c.source.reads) != 0 {
			t.Fatalf("invalid scope had side effects: %v", scope)
		}
	}
}

func TestMCPOptionalTools(t *testing.T) {
	for _, feature := range []string{"none", "history", "resourceMap"} {
		c := newSettingsClient(t)
		payload := settingsScope{false, []string{"first"}, false, []string{"one"}}.payload()
		if feature != "none" {
			payload[feature] = true
		}
		key := c.ui(t, "POST", payload, "").Key
		rpc := func(method string, params mcpObject) string {
			return c.request(t, "POST", "/mcp", key, "", mcpObject{"jsonrpc": "2.0", "id": 1, "method": method, "params": params}, 200)
		}
		catalog := rpc("tools/list", mcpObject{})
		for name, flag := range map[string]string{"signal_history": "history", "resource_map": "resourceMap"} {
			enabled := feature == flag
			if strings.Contains(catalog, name) != enabled {
				t.Fatal("wrong tool visibility")
			}
			for _, ns := range []string{"one", "other"} {
				args := mcpObject{"context": "first", "namespace": ns}
				if name == "resource_map" {
					args["id"] = "fixture-signal"
				}
				response := rpc("tools/call", mcpObject{"name": name, "arguments": args})
				if enabled && ns == "one" {
					if !strings.Contains(response, `"isError":true`) {
						t.Fatal("expected unavailable source")
					}
				} else if !strings.Contains(response, "-32602") {
					t.Fatal("tool or namespace not granted")
				}
			}
		}
	}
}

func TestMCPMultipleGrants(t *testing.T) {
	c := newSettingsClient(t)
	a := settingsScope{false, []string{"first"}, false, []string{"one"}}.payload()
	a["history"] = true
	first := c.ui(t, "POST", a, "")
	b := settingsScope{false, []string{"second"}, false, []string{"two"}}.payload()
	b["resourceMap"] = true
	b["label"] = "Assistant"
	b["durationMinutes"] = 129600
	second := c.ui(t, "POST", b, "")
	if len(second.Grants) != 2 || second.Grants[1].Label != "Assistant" || second.Key == first.Key || second.CreatedID == first.CreatedID {
		t.Fatal("grant isolation")
	}
	end, err := time.Parse(time.RFC3339Nano, second.Grants[1].ExpiresAt)
	if err != nil || time.Until(end) < 89*24*time.Hour {
		t.Fatal("long lifetime")
	}
	one, two := mcpObject{"context": "first", "namespace": "one"}, mcpObject{"context": "second", "namespace": "two"}
	c.checkPair(t, first.Key, one, true)
	c.checkPair(t, first.Key, two, false)
	c.checkPair(t, second.Key, one, false)
	c.checkPair(t, second.Key, two, true)
	for i, k := range []string{first.Key, second.Key} {
		catalog := c.request(t, "POST", "/mcp", k, "", mcpObject{"jsonrpc": "2.0", "method": "tools/list", "id": 1}, 200)
		if strings.Contains(catalog, "signal_history") != (i == 0) || strings.Contains(catalog, "resource_map") != (i == 1) {
			t.Fatal("combined permissions")
		}
		c.ui(t, "GET", nil, k)
	}
	c.ui(t, "DELETE", mcpObject{"id": first.CreatedID}, first.Key)
	c.request(t, "POST", "/mcp", first.Key, "", signalCall(one), 401)
	c.checkPair(t, second.Key, two, true)
	for i := 1; i < maxMCPGrants; i++ {
		c.ui(t, "POST", a, "")
	}
	c.request(t, "POST", settingsPath, c.token, settingsOrigin, a, 409)
	ctl := c.h.(*mcpControl)
	ctl.active[1].expires = time.Now().Add(-time.Minute)
	if len(c.ui(t, "POST", a, "").Grants) != maxMCPGrants {
		t.Fatal("expiry did not release slot")
	}
	c.checkPair(t, second.Key, two, true)
}

func TestMCPSettingsAuthorityAndRevocation(t *testing.T) {
	c := newSettingsClient(t)
	payload := settingsScope{false, []string{"first"}, false, []string{"one"}}.payload()
	const foreign = "http://127.0.0.1:10444"
	c.request(t, "GET", settingsPath, "", settingsOrigin, nil, 401)
	c.request(t, "POST", settingsPath, "", settingsOrigin, payload, 401)
	c.request(t, "POST", settingsPath, c.token, foreign, payload, 403)
	created := c.ui(t, "POST", payload, "")
	if len(created.Grants) != 1 || created.Key == "" {
		t.Fatal("expected active grant")
	}
	key := created.Key
	revoke := mcpObject{"id": created.CreatedID}
	args := mcpObject{"context": "first", "namespace": "one"}
	call := signalCall(args)
	c.request(t, "GET", settingsPath, key, settingsOrigin, nil, 401)
	c.request(t, "POST", "/mcp", c.token, "", call, 401)
	c.request(t, "POST", "/mcp", key, settingsOrigin, call, 403)
	c.request(t, "POST", settingsPath, c.token, settingsOrigin, mcpObject{"durationMinutes": -1}, 400)
	c.request(t, "DELETE", settingsPath, key, settingsOrigin, revoke, 401)
	c.request(t, "DELETE", settingsPath, c.token, foreign, revoke, 403)
	c.request(t, "DELETE", settingsPath, c.token, settingsOrigin, mcpObject{"id": "stale"}, 409)
	if len(c.source.reads) != 0 {
		t.Fatal("rejected requests read signals")
	}
	c.checkPair(t, key, args, true)
	if len(c.ui(t, "DELETE", revoke, key).Grants) != 0 || len(c.ui(t, "GET", nil, key).Grants) != 0 {
		t.Fatal("revoked grant still visible")
	}
	c.request(t, "POST", "/mcp", key, "", call, 401)
	if len(c.source.reads) != 1 {
		t.Fatal("unexpected read after revocation")
	}
}
