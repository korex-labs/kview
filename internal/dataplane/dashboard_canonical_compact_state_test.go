package dataplane

import (
	"context"
	"fmt"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"github.com/korex-labs/kview/v5/internal/kube/dto"
	"github.com/korex-labs/kview/v5/internal/localhistory"
)

// A successful empty LIST is evidence for an empty comparison domain, not a
// missing source. These domains, not the active count alone, stressed storage.
func compactStateEmptyList[I any](store *namespacedSnapshotStore[Snapshot[I]], ns string, meta SnapshotMetadata) {
	setNamespacedSnapshot(store, ns, Snapshot[I]{Meta: meta})
}

func TestDashboardCanonicalCompactStateAtScale(t *testing.T) {
	const scopes = 603
	const high, medium, low = 3545, 1730, 449
	m, p, _ := canonicalFixture(t, 0, 0, 0, scopes)
	at := time.Date(2026, 1, 15, 12, 5, 0, 0, time.UTC)
	meta := p.snapshotMetaHot(at)
	inventory, _ := peekClusterSnapshot(&p.nsStore)
	inventory.Meta = meta
	setClusterSnapshot(&p.nsStore, inventory)
	setClusterSnapshot(&p.nodesStore, NodesSnapshot{Meta: meta})
	for i := 0; i < scopes; i++ {
		ns := fmt.Sprintf("space-%03d", i)
		var pods []dto.PodListItemDTO
		for j := i; j < high; j += scopes {
			pods = append(pods, dto.PodListItemDTO{Name: fmt.Sprintf("pull-%d", j), UID: fmt.Sprintf("00000000-0000-4000-8000-%012d", j), Namespace: ns, Phase: "Running", Ready: "1/1", ContainerWaitingReasons: []string{"ImagePullBackOff"}})
		}
		for j := i; j < medium; j += scopes {
			pods = append(pods, dto.PodListItemDTO{Name: fmt.Sprintf("pending-%d", j), UID: fmt.Sprintf("00000000-0000-4000-8001-%012d", j), Namespace: ns, Phase: "Pending", HealthReason: "Unschedulable"})
		}
		var cms []dto.ConfigMapDTO
		for j := i; j < low; j += scopes {
			cms = append(cms, dto.ConfigMapDTO{Name: fmt.Sprintf("cm-%d", j), Namespace: ns})
		}
		setNamespacedSnapshot(&p.podsStore, ns, PodsSnapshot{Meta: meta, Items: pods})
		setNamespacedSnapshot(&p.cmsStore, ns, ConfigMapsSnapshot{Meta: meta, Items: cms})
		compactStateEmptyList(&p.depsStore, ns, meta)
		compactStateEmptyList(&p.svcsStore, ns, meta)
		compactStateEmptyList(&p.ingStore, ns, meta)
		compactStateEmptyList(&p.pvcsStore, ns, meta)
		compactStateEmptyList(&p.secsStore, ns, meta)
		compactStateEmptyList(&p.saStore, ns, meta)
		compactStateEmptyList(&p.rolesStore, ns, meta)
		compactStateEmptyList(&p.roleBindingsStore, ns, meta)
		compactStateEmptyList(&p.helmReleasesStore, ns, meta)
		compactStateEmptyList(&p.dsStore, ns, meta)
		compactStateEmptyList(&p.stsStore, ns, meta)
		compactStateEmptyList(&p.rsStore, ns, meta)
		compactStateEmptyList(&p.jobsStore, ns, meta)
		compactStateEmptyList(&p.cjStore, ns, meta)
		compactStateEmptyList(&p.hpaStore, ns, meta)
		compactStateEmptyList(&p.rqStore, ns, meta)
		compactStateEmptyList(&p.lrStore, ns, meta)
		compactStateEmptyList(&p.podMetricsStore, ns, meta)
	}
	path := filepath.Join(t.TempDir(), "history.db")
	open := func() *localhistory.Store {
		t.Helper()
		store, err := localhistory.OpenReal(path, 30)
		if err != nil {
			t.Fatal(err)
		}
		return store
	}
	store := open()
	t.Cleanup(func() {
		if store != nil {
			if err := store.Close(); err != nil {
				t.Error(err)
			}
		}
	})
	event := localhistory.Publication{Context: "contextA", Epoch: "epoch"}
	publish := func(now time.Time) localhistory.TrendPoint {
		t.Helper()
		// No cache writes between the two consumers. Limit presentation to one row,
		// never the population used as the History oracle.
		projection := m.canonicalDashboardSignals(p, NamespaceSnapshot{}, nil, NodesSnapshot{}, now)
		panel := projection.dashboardSummary(1, ClusterDashboardListOptions{SignalsLimit: 1})
		want := [3]int{panel.High, panel.Medium, panel.Low}
		if want != [3]int{high, medium, low} {
			t.Fatalf("Dashboard fixture: got %v", want)
		}
		batch := m.HistoryPublicationBatch(context.Background(), event, now)
		if batch.Diagnostics.EvaluatedScopes != scopes {
			t.Fatalf("evaluated %d of %d namespaces", batch.Diagnostics.EvaluatedScopes, scopes)
		}
		if err := store.AppendTrends(batch); err != nil {
			t.Fatalf("append at %s: %v", now, err)
		}
		point := canonicalQuery(t, store, now)
		if point.Counts == nil || [3]int{point.Counts.High, point.Counts.Medium, point.Counts.Low} != want {
			t.Fatalf("History counts %+v, Dashboard %v", point.Counts, want)
		}
		// Unknown ConfigMap identities limit transition evidence, not active counts.
		if !point.SampleAt.Equal(now) || point.Coverage != "complete" || point.ChangesCoverage != "partial" {
			t.Fatalf("unexpected observation or coverage: %+v", point)
		}
		return point
	}
	first := publish(at)
	// A later successful Pod LIST in a single namespace advances the sample,
	// without losing other namespaces or rediscovering unchanged identities.
	// Keep the other source snapshots within their freshness window: this
	// scenario isolates storage admission, not a simultaneous coverage change.
	at = at.Add(time.Second)
	event.Namespace, event.Kind, event.ObservedAt = "space-602", "pods", at
	snap, _ := peekNamespacedSnapshot(&p.podsStore, event.Namespace)
	snap.Meta = p.snapshotMetaHot(at)
	setNamespacedSnapshot(&p.podsStore, event.Namespace, snap)
	later := publish(at)
	if *later.Counts != *first.Counts {
		t.Fatalf("unchanged population gained events: before %+v, after %+v", first.Counts, later.Counts)
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	store = nil
	store = open()
	if restored := canonicalQuery(t, store, at); !reflect.DeepEqual(restored, later) {
		t.Fatalf("reopen changed severity point: before %+v, after %+v", later, restored)
	}
}
