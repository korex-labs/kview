package dataplane

import (
	"context"
	"slices"
	"testing"
	"time"

	"github.com/korex-labs/kview/v5/internal/kube/dto"
)

func TestCronJobLiveProjectionRevisionsAndCacheReread(t *testing.T) {
	const ns = "sample"
	now := time.Now()
	p := &clusterPlane{}
	m := &manager{planes: map[string]*clusterPlane{"fixture": p}}
	s := blockFixture(now, 0)
	setNamespacedSnapshot(&p.cjStore, ns, s.cjs)
	setNamespacedSnapshot(&p.jobsStore, ns, s.jobs)
	setNamespacedSnapshot(&p.podsStore, ns, s.pods)
	read := func() (string, *dto.CronJobScheduleBlock) {
		t.Helper()
		r, err := m.ListSnapshotRevision(context.Background(), "fixture", ResourceKindCronJobs, ns)
		snap, ok := m.CachedResourceSnapshot("fixture", ns, ResourceKindCronJobs)
		if err != nil || !ok || r.Revision != "1" || snap.Meta.Revision != 1 || r.ProjectionRevision == "" {
			t.Fatalf("unexpected revision or reread: %+v ok=%v err=%v", r, ok, err)
		}
		return r.ProjectionRevision, snap.Items.([]dto.CronJobDTO)[0].ScheduleBlock
	}
	initial, block := read()
	if block == nil || block.PodReason != "ImagePullBackOff" {
		t.Fatalf("initial evidence: %+v", block)
	}
	// Expiry changes the marker without writing to any store.
	cjs, _ := peekNamespacedSnapshot(&p.cjStore, ns)
	expired := p.cronJobEvidenceRevision(ns, cjs, now.Add(p.currentPolicy().SnapshotTTL(ResourceKindCronJobs)+time.Second))
	if expired == initial || expired != "none" {
		t.Fatalf("expiry: %q -> %q", initial, expired)
	}
	s.pods.Items = slices.Clone(s.pods.Items)
	s.pods.Items[0].ContainerWaitingReasons = nil
	setNamespacedSnapshot(&p.podsStore, ns, s.pods)
	podChange, block := read()
	if podChange == initial || block == nil || block.PodReason != "" {
		t.Fatalf("Pod-only change: %q %+v", podChange, block)
	}
	setNamespacedSnapshot(&p.jobsStore, "unrelated", s.jobs)
	if other, _ := read(); other != podChange {
		t.Fatal("unrelated namespace invalidated projection")
	}
	s.jobs.Items = slices.Clone(s.jobs.Items)
	s.jobs.Items[0].Status = "Complete"
	setNamespacedSnapshot(&p.jobsStore, ns, s.jobs)
	terminal, block := read()
	if terminal == podChange || block != nil {
		t.Fatalf("Job-only completion: %q %+v", terminal, block)
	}
	missing, err := m.ListSnapshotRevision(context.Background(), "unknown", ResourceKindCronJobs, ns)
	if err != nil || missing.Known || len(m.planes) != 1 {
		t.Fatalf("cache miss created state: %+v, %v", missing, err)
	}
}
