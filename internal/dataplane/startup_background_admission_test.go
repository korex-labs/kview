package dataplane

import (
	"context"
	"sync/atomic"
	"testing"
	"time"

	"github.com/korex-labs/kview/v5/internal/cluster"
	"github.com/korex-labs/kview/v5/internal/kube/dto"
)

type admissionClients struct{ calls atomic.Int32 }

func (c *admissionClients) GetClientsForContext(ctx context.Context, name string) (*cluster.Clients, string, error) {
	c.calls.Add(1)
	return failingClientsProvider{}.GetClientsForContext(ctx, name)
}

func TestStartupBackgroundAdmissionPartialPass(t *testing.T) {
	m, gated := startupPlaneManager(t)
	sp := &backgroundTestPersistence{snapshotPersistence: gated.snapshotPersistence, started: make(chan struct{}), release: make(chan struct{}), pageFail: true}
	m.persistence = sp
	clients := &admissionClients{}
	m.clients = clients
	m.scheduler = newWorkScheduler(1)
	m.nsEnrich = newNsEnrichmentCoordinator()
	m.observerEnsureLast = map[string]time.Time{}
	policy := &m.bundle.Global
	policy.AllContextEnrichment.Enabled = true
	policy.AllContextEnrichment.PauseOnUserActivity = false
	policy.Observers.NodesEnabled = true
	policy.NamespaceEnrichment.Sweep.Enabled = false
	ctx := context.Background()
	if m.SnapshotHydrating("unknown") || len(m.planes) != 0 {
		t.Fatal("probe activated a plane")
	}
	// The timer itself can create the target: admission must be after creation,
	// but before starting even its immediate namespace and node observers.
	if err := m.WarmClusterBackground(ctx, "target"); err != nil {
		t.Fatal(err)
	}
	startupAwait(t, sp.started)
	released := false
	defer func() {
		if !released {
			close(sp.release)
			awaitHydrationWorker(t, m)
		}
	}()
	p := m.planes["target"]
	items := []dto.NamespaceListItemDTO{{Name: "app"}}
	hints := NamespaceEnrichHints{Focus: "app"}
	if !m.SnapshotHydrating("target") || m.SnapshotHydrating("other") || p.observers != nil || clients.calls.Load() != 0 {
		t.Fatal("speculative target activated or hydration was not context-specific")
	}
	if rev := m.BeginNamespaceListProgressiveEnrichment("target", items, hints); rev != 0 || len(m.nsEnrich.byCluster) != 0 {
		t.Fatal("started namespace work during hydration")
	}
	// The same plane still permits an explicitly requested read and its required observer tick.
	_, _ = m.PodsSnapshot(ctx, "target", "app")
	before := clients.calls.Load()
	if before == 0 {
		t.Fatal("foreground read was gated")
	}
	interval := time.Minute
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	p.nodeObserverTick(ctx, m.scheduler, clients, nil, &interval, ticker)
	if clients.calls.Load() == before || p.observers == nil || p.observers.nodesState == "" {
		t.Fatal("required observer did not run")
	}
	close(sp.release)
	released = true
	awaitHydrationWorker(t, m)
	if m.SnapshotHydrating("target") || !p.persistHydrationPartial.Load() {
		t.Fatal("expected completed partial pass")
	}
	before = clients.calls.Load()
	if err := m.WarmClusterBackground(ctx, "target"); err == nil || clients.calls.Load() == before {
		t.Fatalf("next all-context pass: err=%v calls=%d before=%d admission=%s", err, clients.calls.Load(), before, m.scheduler.BackgroundAdmission("target"))
	}
	if rev := m.BeginNamespaceListProgressiveEnrichment("target", items, hints); rev == 0 {
		t.Fatal("next hinted list did not admit enrichment")
	}
	m.nsEnrich.byCluster["target"].cancel()
}
