package server

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/korex-labs/kview/v5/internal/cluster"
	"github.com/korex-labs/kview/v5/internal/dataplane"
)

// TestMCPDemo uses real HTTP on two ephemeral loopback listeners. Only Kubernetes
// is simulated. Never print bearer values, raw responses or opaque signal IDs.
func TestMCPDemo(t *testing.T) {
	var reads atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reads.Add(1)
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v1/namespaces/shop/pods":
			_, _ = fmt.Fprint(w, `{"kind":"PodList","apiVersion":"v1","items":[
 {"metadata":{"name":"checkout-old","namespace":"shop","uid":"old"},"spec":{"containers":[{"name":"api"}]},"status":{"phase":"Running","containerStatuses":[{"name":"api","ready":true,"state":{"running":{}}}]}},
 {"metadata":{"name":"checkout-new","namespace":"shop","uid":"new"},"spec":{"containers":[{"name":"api"}]},"status":{"phase":"Running","containerStatuses":[{"name":"api","ready":false,"state":{"waiting":{"reason":"CrashLoopBackOff","message":"not-for-export"}}}]}}]}`)
		case "/api/v1/namespaces/shop/events":
			_, _ = fmt.Fprint(w, `{"kind":"EventList","apiVersion":"v1","items":[]}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	path := filepath.Join(t.TempDir(), "demo-config")
	cfg := `apiVersion: v1
kind: Config
current-context: demo
clusters:
- name: local
  cluster: {server: "` + upstream.URL + `"}
contexts:
- name: demo
  context: {cluster: local, namespace: shop}
`
	if err := os.WriteFile(path, []byte(cfg), 0600); err != nil {
		t.Fatal(err)
	}
	mgr, err := cluster.NewManagerWithLoggerAndConfig(discardLogger{}, path)
	if err != nil {
		t.Fatal(err)
	}
	s, _ := newTestServer(t)
	s.mgr = mgr
	s.dp = dataplane.NewManager(dataplane.ManagerConfig{ClusterManager: mgr})
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	snap, err := s.dp.PodsSnapshot(ctx, "demo", "shop")
	// Drain optional Events enrichment before measuring cache-only calls.
	s.dp.ClosePodsLive()
	if err != nil || len(snap.Items) != 2 || reads.Load() == 0 {
		t.Fatalf("synthetic Pod warm-up failed: %v", err)
	}
	baseline := reads.Load()
	t.Log("Fixture: 2 Pods in demo/shop; Deployment and Job snapshots not loaded")
	endpoint := httptest.NewUnstartedServer(nil)
	defer endpoint.Close()
	var random [32]byte
	rand.Read(random[:])
	key := hex.EncodeToString(random[:])
	endpoint.Config.Handler, err = s.WithMCP(s.Router(), endpoint.Listener.Addr().String(), "demo", "shop", strings.NewReader(key))
	if err != nil {
		t.Fatal(err)
	}
	endpoint.Start()
	client := endpoint.Client()
	client.Timeout = 3 * time.Second
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	type obj = map[string]any
	id := 0
	rpc := func(method string, params obj, authenticated bool, status, code int) json.RawMessage {
		t.Helper()
		id++
		msg := obj{"jsonrpc": "2.0", "method": method, "params": params}
		if method != "notifications/initialized" {
			msg["id"] = id
		}
		body, err := json.Marshal(msg)
		if err != nil {
			t.Fatal(err)
		}
		req, err := http.NewRequestWithContext(ctx, "POST", endpoint.URL+"/mcp", bytes.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Accept", "application/json, text/event-stream")
		if method != "initialize" {
			req.Header.Set("MCP-Protocol-Version", "2025-11-25")
		}
		if authenticated {
			req.Header.Set("Authorization", "Bearer "+key)
		}
		resp, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = resp.Body.Close() }()
		if resp.StatusCode != status {
			t.Fatalf("%s: HTTP %d", method, resp.StatusCode)
		}
		if status != 200 {
			return nil
		}
		var wire struct {
			JSONRPC string
			ID      int
			Result  json.RawMessage
			Error   *struct{ Code int }
		}
		if json.NewDecoder(resp.Body).Decode(&wire) != nil || wire.ID != id || wire.JSONRPC != "2.0" {
			t.Fatal("invalid JSON-RPC envelope")
		}
		if code != 0 {
			if wire.Error == nil || wire.Error.Code != code || wire.Result != nil {
				t.Fatal("expected scoped refusal")
			}
			return nil
		}
		if wire.Error != nil || wire.Result == nil || bytes.Contains(wire.Result, []byte("not-for-export")) {
			t.Fatalf("%s: unexpected result", method)
		}
		return wire.Result
	}
	init := obj{"protocolVersion": "2025-11-25", "capabilities": obj{}, "clientInfo": obj{"name": "kview-demo", "version": "1"}}
	rpc("initialize", init, false, 401, 0)
	t.Log("No bearer -> HTTP 401")
	var hello struct {
		ProtocolVersion string
		Capabilities    map[string]json.RawMessage
	}
	if json.Unmarshal(rpc("initialize", init, true, 200, 0), &hello) != nil || hello.ProtocolVersion != "2025-11-25" || hello.Capabilities["tools"] == nil {
		t.Fatal("handshake")
	}
	rpc("notifications/initialized", obj{}, true, 202, 0)
	t.Logf("initialize -> %s; initialized -> HTTP 202", hello.ProtocolVersion)
	var catalog struct {
		Tools []struct {
			Name        string
			Annotations struct{ ReadOnlyHint bool }
		}
	}
	if json.Unmarshal(rpc("tools/list", obj{}, true, 200, 0), &catalog) != nil {
		t.Fatal("catalog")
	}
	var names []string
	for _, tool := range catalog.Tools {
		if !tool.Annotations.ReadOnlyHint {
			t.Fatal("expected read-only tools")
		}
		names = append(names, tool.Name)
	}
	slices.Sort(names)
	if !slices.Equal(names, []string{"connection_info", "list_contexts", "list_namespaces", "list_signals", "signal_details", "signal_summary"}) {
		t.Fatal("unexpected tool catalog")
	}
	t.Logf("tools/list -> %s", strings.Join(names, ", "))
	call := func(name string, args obj, out any) {
		t.Helper()
		var result struct {
			IsError bool
			Content []struct{ Type, Text string }
		}
		raw := rpc("tools/call", obj{"name": name, "arguments": args}, true, 200, 0)
		if json.Unmarshal(raw, &result) != nil || result.IsError || len(result.Content) != 1 || result.Content[0].Type != "text" || json.Unmarshal([]byte(result.Content[0].Text), out) != nil {
			t.Fatalf("%s: expected JSON text result", name)
		}
	}
	var info struct {
		Context, Namespace string
		ReadOnly           bool
		ExpiresAt          time.Time
	}
	call("connection_info", obj{}, &info)
	if !info.ReadOnly || info.Context != "demo" || info.Namespace != "shop" || !info.ExpiresAt.After(time.Now()) {
		t.Fatal("grant")
	}
	t.Logf("connection_info -> %s/%s readOnly=%t", info.Context, info.Namespace, info.ReadOnly)
	var inventory struct{ Contexts, Namespaces []string }
	call("list_contexts", obj{}, &inventory)
	if !slices.Equal(inventory.Contexts, []string{info.Context}) {
		t.Fatal("context discovery")
	}
	call("list_namespaces", obj{"context": info.Context}, &inventory)
	if !slices.Equal(inventory.Namespaces, []string{info.Namespace}) {
		t.Fatal("namespace discovery")
	}
	t.Log("discovery -> demo/shop from cached workloads")
	scope := obj{"context": info.Context, "namespace": info.Namespace}
	var summary struct {
		SampleSize         int
		BySeverity, ByRule map[string]int
		Truncated          *bool
		Sources            map[string]struct{ Freshness string }
	}
	call("signal_summary", scope, &summary)
	if summary.SampleSize != 1 || summary.BySeverity["high"] != 1 || summary.ByRule["pod_crash_loop_waiting"] != 1 || summary.Truncated == nil || *summary.Truncated || summary.Sources["Deployment"].Freshness != "missing" || summary.Sources["Job"].Freshness != "missing" {
		t.Fatal("unexpected sample or coverage")
	}
	t.Logf("signal_summary -> high=%d truncated=%t; Pod=%s Deployment=%s Job=%s", summary.BySeverity["high"], *summary.Truncated, summary.Sources["Pod"].Freshness, summary.Sources["Deployment"].Freshness, summary.Sources["Job"].Freshness)
	type listing struct {
		Signals []struct{ ID, Kind, Name, Rule, Severity, VerifiedAt string }
	}
	var list, detail listing
	call("list_signals", scope, &list)
	if len(list.Signals) != 1 {
		t.Fatal("expected one signal")
	}
	row := list.Signals[0]
	if row.Name != "checkout-new" || row.Kind != "Pod" || row.ID == "" || row.Rule != "pod_crash_loop_waiting" || row.Severity != "high" {
		t.Fatal("wrong signal")
	}
	t.Logf("list_signals -> %s/%s %s %s", row.Kind, row.Name, row.Severity, row.Rule)
	scope["id"] = row.ID
	call("signal_details", scope, &detail)
	if len(detail.Signals) != 1 || detail.Signals[0].ID != row.ID || detail.Signals[0].Name != row.Name {
		t.Fatal("detail mismatch")
	}
	if _, err := time.Parse(time.RFC3339, detail.Signals[0].VerifiedAt); err != nil {
		t.Fatal("missing verification time")
	}
	t.Log("signal_details -> same Pod and ID, verifiedAt present")
	scope["namespace"] = "other"
	rpc("tools/call", obj{"name": "signal_details", "arguments": scope}, true, 200, -32602)
	t.Log("Same ID in another namespace -> HTTP 200, JSON-RPC error -32602, no result")
	if extra := reads.Load() - baseline; extra != 0 {
		t.Fatalf("unexpected upstream requests: %d", extra)
	}
	t.Log("Additional Kubernetes requests during MCP calls: 0")
}
