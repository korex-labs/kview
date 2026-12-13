package dataplane

import (
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/korex-labs/kview/v5/internal/kube/dto"
)

func TestMCPNamespaceInventory(t *testing.T) {
	p := &clusterPlane{name: "east"}
	m := &manager{planes: map[string]*clusterPlane{"east": p}}
	meta := SnapshotMetadata{ObservedAt: time.Now(), Freshness: FreshnessClassHot}
	setNamespacedSnapshot(&p.podsStore, "team", PodsSnapshot{Meta: meta})
	setNamespacedSnapshot(&p.podsStore, "hidden", PodsSnapshot{Meta: meta})
	setNamespacedSnapshot(&p.podsStore, "denied", PodsSnapshot{Meta: meta, Err: &NormalizedError{}})
	check := func(name, want string) {
		t.Helper()
		names, _, cut, err := m.MCPNamespaces(context.Background(), name, func(ns string) bool { return ns != "hidden" })
		if err != nil || cut || fmt.Sprint(names) != want {
			t.Fatal("wrong cached namespace projection")
		}
	}
	check("absent", "[]")
	check("east", "[team]")
	setClusterSnapshot(&p.nsStore, NamespaceSnapshot{Meta: meta})
	check("east", "[]")
	setClusterSnapshot(&p.nsStore, NamespaceSnapshot{Meta: meta, Items: []dto.NamespaceListItemDTO{{Name: "z"}, {Name: "hidden"}, {Name: "a"}, {Name: "a"}}})
	check("east", "[a z]")
}

func TestMCPSignalsExactResidentScope(t *testing.T) {
	ctx := context.Background()
	observed := time.Now().Add(-24 * time.Hour).UTC().Truncate(time.Second)
	meta := SnapshotMetadata{ObservedAt: observed, Freshness: FreshnessClassHot}
	pod := dto.PodListItemDTO{Name: "app", Namespace: "team", UID: "private-uid", Restarts: 1000, Phase: "private text"}
	foreign := pod
	foreign.Namespace, foreign.Name = "other", "foreign"
	unknown := pod
	unknown.UID = ""
	p := &clusterPlane{name: "east", persistence: func() snapshotPersistence { panic("unexpected persistence") }}
	other := &clusterPlane{name: "west"}
	m := &manager{planes: map[string]*clusterPlane{"east": p, "west": other}}
	setNamespacedSnapshot(&p.podsStore, "team", PodsSnapshot{Meta: meta, Items: []dto.PodListItemDTO{foreign, unknown, pod, pod}})
	setNamespacedSnapshot(&p.podsStore, "other", PodsSnapshot{Meta: meta, Items: []dto.PodListItemDTO{foreign}})
	setNamespacedSnapshot(&other.podsStore, "team", PodsSnapshot{Meta: meta, Items: []dto.PodListItemDTO{pod}})

	for _, key := range [][2]string{{"", "team"}, {"missing", "team"}, {" east", "team"}, {"east", ""}, {"east", "*"}} {
		if rows, scan, err := m.MCPSignals(ctx, key[0], key[1]); err == nil || scan.Truncated || len(rows) != 0 {
			t.Fatalf("accepted invalid or unloaded scope %q", key)
		}
	}
	if rows, scan, err := m.MCPSignals(ctx, "east", "uncached"); err != nil || scan.Truncated || len(rows) != 0 {
		t.Fatal("cold namespace should not fall back")
	}
	read := func(cluster string) MCPSignal {
		t.Helper()
		rows, scan, err := m.MCPSignals(ctx, cluster, "team")
		if err != nil || scan.Truncated || len(rows) != 1 {
			t.Fatalf("unexpected result: count=%d more=%t err=%v", len(rows), scan.Truncated, err)
		}
		return rows[0]
	}
	first := read("east")
	if decoded, err := hex.DecodeString(first.ID); err != nil || len(decoded) != 32 {
		t.Fatal("expected opaque digest")
	}
	if first.Kind != "Pod" || first.Name != "app" || first.Rule != "pod_restarts" || first.Severity == "" || first.Freshness != "stale" || first.VerifiedAt != observed.Format(time.RFC3339) {
		t.Fatal("unexpected stale signal projection")
	}
	if read("east") != first || read("west").ID == first.ID {
		t.Fatal("identity must be stable and context specific")
	}
	if len(m.planes) != 2 || m.planeInit != nil || p.observers != nil || p.hydrationCells != nil || p.podLive != nil || len(p.podsStore.snaps) != 2 || p.podsStore.nsRev["team"] != 1 || p.podsStore.snaps["team"].Meta.Freshness != FreshnessClassHot {
		t.Fatal("read changed plane lifecycle or cache")
	}
	pod.UID = "replacement"
	setNamespacedSnapshot(&p.podsStore, "team", PodsSnapshot{Meta: meta, Items: []dto.PodListItemDTO{pod}})
	if read("east").ID == first.ID {
		t.Fatal("replacement reused old detail ID")
	}
}

func TestMCPSignalsSourceCoverage(t *testing.T) {
	p := &clusterPlane{name: "east"}
	m := &manager{planes: map[string]*clusterPlane{"east": p}}
	setNamespacedSnapshot(&p.podsStore, "team", PodsSnapshot{Meta: SnapshotMetadata{ObservedAt: time.Now(), Freshness: FreshnessClassHot}})
	setNamespacedSnapshot(&p.jobsStore, "team", JobsSnapshot{Meta: SnapshotMetadata{ObservedAt: time.Now().Add(-24 * time.Hour)}, Items: []dto.JobDTO{{Name: "missing-uid", Namespace: "team"}}})
	rows, scan, err := m.MCPSignals(context.Background(), "east", "team")
	if err != nil || len(rows) != 0 || scan.Truncated || scan.Skipped != 1 || scan.Sources["Pod"].ObservedAt == "" || scan.Sources["Job"].Freshness != "stale" || scan.Sources["Deployment"].Freshness != "missing" {
		t.Fatal("missing, skipped and observed empty must differ")
	}
}

func TestMCPSignalsBoundsAndCancellation(t *testing.T) {
	p := &clusterPlane{name: "east"}
	m := &manager{planes: map[string]*clusterPlane{"east": p}}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	jobs := make([]dto.JobDTO, 101)
	for i := range jobs {
		name := fmt.Sprintf("job-%d", i)
		jobs[i] = dto.JobDTO{Namespace: "team", Name: name, UID: name, Status: "Failed"}
	}
	check := func(items []dto.JobDTO, count int, truncated bool) {
		t.Helper()
		setNamespacedSnapshot(&p.jobsStore, "team", JobsSnapshot{Meta: SnapshotMetadata{ObservedAt: time.Now(), Freshness: FreshnessClassStale}, Items: items})
		rows, scan, err := m.MCPSignals(ctx, "east", "team")
		if err != nil || scan.Truncated != truncated || len(rows) != count {
			t.Fatalf("count=%d more=%t err=%v", len(rows), scan.Truncated, err)
		}
		for _, row := range rows {
			if row.Rule != "abnormal_job" || row.Freshness != "stale" {
				t.Fatal("wrong job rule or freshness")
			}
		}
	}
	check(jobs[:100], 100, false)
	check(jobs, 100, true)
	check(append(make([]dto.JobDTO, mcpSignalScanLimit), jobs[0]), 0, true)
	cancel()
	if rows, scan, err := m.MCPSignals(ctx, "east", "team"); !errors.Is(err, context.Canceled) || scan.Truncated || len(rows) != 0 {
		t.Fatal("expected cancellation without partial data")
	}
}
