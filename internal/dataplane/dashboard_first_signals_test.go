package dataplane

import (
	"fmt"
	"reflect"
	"slices"
	"testing"
	"time"

	"github.com/korex-labs/kview/v5/internal/kube/dto"
)

// A fresh manager and no prior Dashboard/history request each iteration. Separate
// cold plane + demand-loaded inventory from a first projection with resident cells.
func BenchmarkFirstDashboardSignals(b *testing.B) {
	for _, disk := range []bool{false, true} {
		b.Run(map[bool]string{true: "ColdPlane", false: "Resident"}[disk], func(b *testing.B) {
			b.StopTimer()
			b.Setenv("XDG_CACHE_HOME", b.TempDir())
			policy := DefaultDataplanePolicy()
			policy.Persistence.Enabled = disk
			policy.NamespaceEnrichment.Enabled = false
			policy.Observers.Enabled = false
			policy.Metrics.Enabled = false
			const cluster = "synthetic"
			var ns NamespaceSnapshot
			var nodes NodesSnapshot
			pods := map[string]PodsSnapshot{}
			meta := SnapshotMetadata{ObservedAt: time.Now().UTC(), Freshness: FreshnessClassHot}
			ns.Meta = meta
			nodes.Meta = meta
			for i := range 64 {
				n := fmt.Sprintf("ns-%03d", i)
				ns.Items = append(ns.Items, dto.NamespaceListItemDTO{Name: n})
				node := fmt.Sprintf("node-%03d", i)
				nodes.Items = append(nodes.Items, dto.NodeListItemDTO{Name: node})
				rows := make([]dto.PodListItemDTO, 128)
				for j := range rows {
					rows[j] = dto.PodListItemDTO{Name: fmt.Sprintf("pod-%03d", j), Namespace: n, Phase: "Running", Ready: "1/1", Node: node}
					if j%4 == 0 {
						rows[j].Restarts = 30
					}
				}
				pods[n] = PodsSnapshot{Items: rows, Meta: meta}
			}
			if disk {
				sp, err := openBoltSnapshotPersistence("")
				if err != nil {
					b.Fatal(err)
				}
				save := func(k ResourceKind, n string, v any) {
					if err := sp.Save(cluster, k, n, v); err != nil {
						b.Fatal(err)
					}
				}
				save(ResourceKindNamespaces, "", ns)
				save(ResourceKindNodes, "", nodes)
				for n, s := range pods {
					save(ResourceKindPods, n, s)
				}
				if err := sp.Close(); err != nil {
					b.Fatal(err)
				}
			}
			var totals DashboardSignalsTimings
			var coverage int
			for range b.N {
				m := NewManager(ManagerConfig{Policy: policy}).(*manager)
				m.clients = persistenceFailingClientsProvider{}
				if !disk {
					pa, _ := m.PlaneForCluster(b.Context(), cluster)
					p := pa.(*clusterPlane)
					setClusterSnapshot(&p.nsStore, ns)
					setClusterSnapshot(&p.nodesStore, nodes)
					for n, s := range pods {
						setNamespacedSnapshot(&p.podsStore, n, s)
					}
				}
				b.StartTimer()
				var stages DashboardSignalsTimings
				got := m.DashboardSignalsSummary(b.Context(), cluster, ClusterDashboardListOptions{Timings: &stages})
				b.StopTimer()
				if got.Visibility.Namespaces.Total != 64 || got.Visibility.Nodes.Total != 64 || (!disk && got.Signals.PodRestartSignals != 2048) {
					b.Fatalf("unexpected inventory or restart counts: %d/%d/%d", got.Visibility.Namespaces.Total, got.Visibility.Nodes.Total, got.Signals.PodRestartSignals)
				}
				coverage += got.Coverage.NamespacesInResourceTotals
				totals.Plane += stages.Plane
				totals.Namespaces += stages.Namespaces
				totals.Nodes += stages.Nodes
				totals.Projection += stages.Projection
				m.ClosePodsLive()
				if sp := m.currentPersistence(); sp != nil {
					if err := sp.Close(); err != nil {
						b.Fatal(err)
					}
				}
			}
			b.ReportMetric(float64(coverage)/float64(b.N), "resident-ns")
			for k, d := range map[string]time.Duration{"plane": totals.Plane, "namespaces": totals.Namespaces, "nodes": totals.Nodes, "projection": totals.Projection} {
				b.ReportMetric(float64(d.Microseconds())/float64(b.N), k+"-us/op")
			}
		})
	}
}

func TestDashboardPanelMatchesIndexedSummary(t *testing.T) {
	var rows []ClusterDashboardSignal
	for i := range 60 {
		s := dashboardPodRestartSignal("ns", dto.PodListItemDTO{Name: fmt.Sprintf("pod-%02d", 59-i), Restarts: int32(5 + i)}, 5)
		s.LastSeenAt = int64(i + 1)
		rows = append(rows, s)
	}
	p := canonicalDashboardProjection{items: rows, suppressed: rows[:2]}
	before := slices.Clone(rows)
	for _, filter := range []string{"", "kind:Pod", "newest", "high"} {
		opts := ClusterDashboardListOptions{SignalsFilter: filter, SignalsOffset: 2, SignalsLimit: 5}
		opts.signalNodeKey = p.signalNodeKey
		store := newDashboardSignalStore()
		store.Add(rows...)
		want := store.Summary(10, opts)
		want.Suppressed = p.suppression
		want.SuppressedItems = suppressionProjectionSample(p.suppressed)
		if got := p.dashboardSummary(10, opts); !reflect.DeepEqual(got, want) {
			t.Fatalf("panel differs for %q", filter)
		}
		if !reflect.DeepEqual(rows, before) {
			t.Fatal("panel mutated canonical input")
		}
	}
}
