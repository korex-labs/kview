package server

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/korex-labs/kview/v5/internal/cluster"
	"github.com/korex-labs/kview/v5/internal/dataplane"
)

type startupAdmissionDP struct {
	*stubDataplane
	pending string
	warm    []string
	metrics chan string
	checked []string
}

func (d *startupAdmissionDP) SnapshotHydrating(name string) bool {
	d.checked = append(d.checked, name)
	return name == d.pending
}
func (d *startupAdmissionDP) WarmClusterBackground(_ context.Context, name string) error {
	d.warm = append(d.warm, name)
	return nil
}
func (d *startupAdmissionDP) NodeMetricsSnapshot(_ context.Context, name string) (dataplane.NodeMetricsSnapshot, error) {
	d.metrics <- name
	return dataplane.NodeMetricsSnapshot{}, nil
}

func TestStartupBackgroundAdmissionDashboardAndFanout(t *testing.T) {
	s, h := newTestServer(t)
	const active = "test-context"
	path := filepath.Join(t.TempDir(), "config")
	config := strings.Replace(minimalKubeconfig, "current-context:", "- context: {cluster: test-cluster, user: test-user}\n  name: other\ncurrent-context:", 1)
	if err := os.WriteFile(path, []byte(config), 0600); err != nil {
		t.Fatal(err)
	}
	mgr, err := cluster.NewManagerWithLoggerAndConfig(discardLogger{}, path)
	if err != nil {
		t.Fatal(err)
	}
	s.mgr = mgr
	d := &startupAdmissionDP{stubDataplane: s.dp.(*stubDataplane), pending: active, metrics: make(chan string, 2)}
	s.dp = d
	contexts := s.mgr.ListContexts()
	if len(contexts) != 2 {
		t.Fatal(contexts)
	}
	idx := 0
	if contexts[idx].Name == active {
		idx++
	}
	if next := s.runAllContextEnrichmentCycle(context.Background(), idx, 1); next != idx || len(d.warm) != 0 {
		t.Fatal("advanced or warmed unrelated target during active restore")
	}
	get := func() {
		t.Helper()
		resp := doReq(t, h, http.MethodGet, "/api/dashboard/signals", testToken, nil)
		if resp.Code != 200 {
			t.Fatal(resp.Code)
		}
	}
	get()
	if d.dashboardSignalsCalls != 1 || len(d.checked) != 2 || d.checked[1] != active {
		t.Fatal("foreground projection or exact-context warmer gate missing")
	}
	d.pending = ""
	get()
	select {
	case name := <-d.metrics:
		if name != active {
			t.Fatal(name)
		}
	case <-time.After(time.Second):
		t.Fatal("node metrics did not resume")
	}
	if next := s.runAllContextEnrichmentCycle(context.Background(), idx, 1); next == idx || len(d.warm) != 1 || d.warm[0] != "other" {
		t.Fatal("cursor did not resume at deferred context")
	}
}
