package dataplane

import (
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/korex-labs/kview/v5/internal/kube/dto"
	cjmap "github.com/korex-labs/kview/v5/internal/kube/resource/cronjobs"
	jobmap "github.com/korex-labs/kview/v5/internal/kube/resource/jobs"
	podmap "github.com/korex-labs/kview/v5/internal/kube/resource/pods"
	"github.com/korex-labs/kview/v5/internal/localhistory"
	batch "k8s.io/api/batch/v1"
	core "k8s.io/api/core/v1"
	meta "k8s.io/apimachinery/pkg/apis/meta/v1"
)

func blockFixture(now time.Time, failed int32) dashboardSnapshotSet {
	yes := true
	start := meta.NewTime(now.Add(-90 * 24 * time.Hour))
	last := meta.NewTime(start.Add(-time.Minute))
	m := (&clusterPlane{}).snapshotMetaHot(now)
	cj := batch.CronJob{ObjectMeta: meta.ObjectMeta{Name: "timer", Namespace: "sample", UID: "parent"}, Spec: batch.CronJobSpec{Schedule: "15 2 * * 1-6", ConcurrencyPolicy: batch.ForbidConcurrent}, Status: batch.CronJobStatus{LastScheduleTime: &last, Active: []core.ObjectReference{{APIVersion: "batch/v1", Kind: "Job", Namespace: "sample", Name: "run", UID: "child"}}}}
	job := batch.Job{ObjectMeta: meta.ObjectMeta{Name: "run", Namespace: "sample", UID: "child", OwnerReferences: []meta.OwnerReference{{APIVersion: "batch/v1", Kind: "CronJob", Name: "timer", UID: "parent", Controller: &yes}}}, Status: batch.JobStatus{Active: 1, Failed: failed, StartTime: &start}}
	pod := core.Pod{ObjectMeta: meta.ObjectMeta{Name: "worker", UID: "pod", Namespace: "sample", OwnerReferences: []meta.OwnerReference{{APIVersion: "batch/v1", Kind: "Job", Name: "run", UID: "child", Controller: &yes}}}, Status: core.PodStatus{Phase: core.PodPending, ContainerStatuses: []core.ContainerStatus{{State: core.ContainerState{Waiting: &core.ContainerStateWaiting{Reason: "ImagePullBackOff"}}}}}}
	return dashboardSnapshotSet{scheduleEvidenceTTL: scheduleTTLs{time.Minute, time.Minute, time.Minute}, cjsOK: true, jobsOK: true, podsOK: true, cjs: CronJobsSnapshot{Meta: m, Items: cjmap.MapCronJobs([]batch.CronJob{cj}, now, nil)}, jobs: JobsSnapshot{Meta: m, Items: jobmap.MapJobs([]batch.Job{job}, now)}, pods: PodsSnapshot{Meta: m, Items: podmap.MapPodListItems([]core.Pod{pod}, nil, now)}}
}

func TestCronJobBlockJoinedEvidence(t *testing.T) {
	now := time.Now().UTC()
	for _, failed := range []int32{1, 2} {
		s := blockFixture(now, failed)
		blocks := scheduleBlocks(now, "sample", s)
		b := blocks[blockID{"timer", "parent"}]
		if b == nil || !b.MissedScheduleBy || b.JobStartedAt >= b.MissedScheduleAt || b.MissedScheduleAt >= now.Unix() || b.PodReason != "ImagePullBackOff" {
			t.Fatalf("block %+v", b)
		}
		row := s.cjs.Items[0]
		row.ScheduleBlock = b
		row = EnrichCronJobListItemsForAPI([]dto.CronJobDTO{row})[0]
		if row.NeedsAttention || row.ListSignalCount != 0 || row.ListSignalSeverity != listSignalOK {
			t.Fatal(row)
		}
		data, _ := json.Marshal(row)
		if !strings.Contains(string(data), `"scheduleBlock":{"jobName":"run","jobUID":"child"`) {
			t.Fatal(string(data))
		}
		signals := detectDashboardSignals(now, "sample", s)
		found := false
		for _, f := range signals {
			if f.SignalType == "abnormal_job" {
				t.Fatal(f)
			}
			if f.SignalType == "cronjob_schedule_blocked" {
				found = true
				if f.Reason != "Job active past scheduled time" || !strings.Contains(f.ActualData, "due by") {
					t.Fatal(f)
				}
			}
		}
		if !found || s.jobs.Items[0].Status != "Running" || s.jobs.Items[0].Failed != failed {
			t.Fatal(signals)
		}
	}
}

func TestCronJobBlockRejectsUntrustedEvidence(t *testing.T) {
	now := time.Now()
	for name, mutate := range map[string]func(*dashboardSnapshotSet){"stale": func(s *dashboardSnapshotSet) { s.jobs.Meta.ObservedAt = now.Add(-time.Hour) }, "denied": func(s *dashboardSnapshotSet) { s.cjs.Err = &NormalizedError{} }, "partial": func(s *dashboardSnapshotSet) { s.jobs.Meta.Coverage = CoverageClassPartial }, "missing": func(s *dashboardSnapshotSet) { s.jobsOK = false }, "suspended": func(s *dashboardSnapshotSet) { s.cjs.Items[0].Suspend = true }, "no active ref": func(s *dashboardSnapshotSet) { s.cjs.Items[0].ActiveJobUID = "" }, "replacement": func(s *dashboardSnapshotSet) { s.jobs.Items[0].UID = "replacement" }, "foreign namespace": func(s *dashboardSnapshotSet) { s.jobs.Items[0].Namespace = "other" }, "noncontroller": func(s *dashboardSnapshotSet) { s.jobs.Items[0].Owners[0].Controller = nil }, "old parent": func(s *dashboardSnapshotSet) { s.jobs.Items[0].Owners[0].UID = "old" }, "terminal": func(s *dashboardSnapshotSet) { s.jobs.Items[0].Status = "Complete" }, "inactive": func(s *dashboardSnapshotSet) { s.jobs.Items[0].Active = 0 }} {
		t.Run(name, func(t *testing.T) {
			s := blockFixture(now, 1)
			mutate(&s)
			if got := scheduleBlocks(now, "sample", s); len(got) != 0 {
				t.Fatal(got)
			}
		})
	}
}

func TestCronJobBlockOptionalPod(t *testing.T) {
	now := time.Now()
	for name, change := range map[string]func(*dashboardSnapshotSet){"unavailable": func(s *dashboardSnapshotSet) { s.podsOK = false }, "denied": func(s *dashboardSnapshotSet) { s.pods.Err = &NormalizedError{} }, "stale": func(s *dashboardSnapshotSet) { s.pods.Meta.Freshness = FreshnessClassStale }, "terminated": func(s *dashboardSnapshotSet) { s.pods.Items[0].Terminating = true }, "different job": func(s *dashboardSnapshotSet) { s.pods.Items[0].Owners[0].UID = "old" }, "different namespace": func(s *dashboardSnapshotSet) { s.pods.Items[0].Namespace = "other" }} {
		t.Run(name, func(t *testing.T) {
			s := blockFixture(now, 2)
			change(&s)
			b := scheduleBlocks(now, "sample", s)[blockID{"timer", "parent"}]
			if b == nil || b.PodName != "" || b.PodReason != "" || b.PodUID != "" {
				t.Fatal(b)
			}
		})
	}
}

func TestCronJobBlockPolicySuppression(t *testing.T) {
	now := time.Now()
	s := blockFixture(now, 1)
	signals := detectCronJobScheduleBlocked(now, "sample", s)
	if len(signals) != 1 {
		t.Fatal(signals)
	}
	p := DefaultDataplanePolicy()
	no := false
	p.Signals.Overrides = map[string]SignalOverride{"cronjob_schedule_blocked": {Enabled: &no}}
	if got := applySignalPolicy(signals, p, "fixture"); len(got) != 0 {
		t.Fatal(got)
	}
	f := signals[0]
	f.HistoryKey = signalHistoryIdentity(f)
	records := map[string]SignalSuppressionRecord{f.HistoryKey: {Mode: SignalSuppressionModeUntilChanged, BaselineFingerprint: clusterDashboardSignalStateFingerprint(f), FingerprintVersion: SignalFingerprintVersion, CreatedAt: now.Unix(), UpdatedAt: now.Unix()}}
	v, h, _ := projectPreparedSignalSuppressions([]ClusterDashboardSignal{f}, records, now)
	if len(v) != 0 || len(h) != 1 {
		t.Fatal(v, h)
	}
}

func TestCronJobBlockObservationWindow(t *testing.T) {
	due := time.Date(2025, 1, 2, 12, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		name            string
		cj, job         int
		deadline        int64
		factual, signal bool
	}{
		{"deadline expired at Job observation", 5, 20, 10, false, false},
		{"deadline expired at CronJob observation", 20, 5, 10, false, false},
		{"not yet due at both", -1, 20, 60, false, false},
		{"exactly due", 0, 5, 60, false, false},
		{"just due", 1, 5, 60, true, false},
		{"eligible overrun", 20, 30, 60, true, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			now := due.Add(30 * time.Second)
			s := blockFixture(now, 0)
			c := &s.cjs.Items[0]
			c.Schedule = "0 12 * * *"
			c.TimeZone = "UTC"
			c.LastScheduleTime = due.Add(-time.Hour).Unix()
			c.StartingDeadlineSeconds = &tc.deadline
			s.cjs.Meta.ObservedAt = due.Add(time.Duration(tc.cj) * time.Second)
			s.jobs.Meta.ObservedAt = due.Add(time.Duration(tc.job) * time.Second)
			if got := len(scheduleBlocks(now, "sample", s)) > 0; got != tc.factual {
				t.Errorf("factual = %t", got)
			}
			if got := len(detectCronJobScheduleBlocked(now, "sample", s)) > 0; got != tc.signal {
				t.Errorf("signal = %t", got)
			}
		})
	}
}

func TestCronJobBlockCanonicalEvidence(t *testing.T) {
	m, p, at := canonicalFixture(t, 0, 0, 0, 1)
	const ns = "space-000"
	const rule = "cronjob_schedule_blocked"
	bundle := m.PolicyBundle()
	bundle.Global.Snapshots.TTLSeconds[string(ResourceKindCronJobs)] = 60
	bundle.Global.Snapshots.TTLSeconds[string(ResourceKindJobs)] = 30
	bundle.Global.Snapshots.TTLSeconds[string(ResourceKindPods)] = 5
	m.SetPolicyBundle(bundle)
	for _, tc := range []struct {
		name           string
		cjAge, jobAge  time.Duration
		partial, known bool
	}{
		{"optional Pod TTL irrelevant", 40 * time.Second, 25 * time.Second, false, true}, {"CronJob expired", 61 * time.Second, 0, false, false}, {"Job expired", 0, 31 * time.Second, false, false}, {"incomplete Job", 0, 0, true, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := blockFixture(at, 0)
			s.cjs.Items[0].Namespace = ns
			s.jobs.Items[0].Namespace = ns
			s.cjs.Meta.ObservedAt = at.Add(-tc.cjAge)
			s.jobs.Meta.ObservedAt = at.Add(-tc.jobAge)
			if tc.partial {
				s.jobs.Meta.Coverage = CoverageClassPartial
			}
			setNamespacedSnapshot(&p.cjStore, ns, s.cjs)
			setNamespacedSnapshot(&p.jobsStore, ns, s.jobs)
			proj := m.canonicalDashboardSignals(p, NamespaceSnapshot{}, nil, NodesSnapshot{}, at)
			ev := proj.domainEvidence(ns, rule)
			if ev.known != tc.known || (!tc.known && ev.priorComplete) {
				t.Errorf("domain = %+v", ev)
			}
			found := false
			for _, sig := range proj.items {
				if sig.SignalType == rule {
					found = true
				}
			}
			if found != tc.known {
				t.Errorf("detected = %t", found)
			}
		})
	}
}

func TestCronJobBlockExpiryNotResolution(t *testing.T) {
	m, p, at := canonicalFixture(t, 0, 0, 0, 1)
	const ns = "space-000"
	at = at.Truncate(time.Hour).Add(5 * time.Minute)
	store, err := localhistory.OpenReal(filepath.Join(t.TempDir(), "history.db"), 30)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := store.Close(); err != nil {
			t.Error(err)
		}
	})
	s := blockFixture(at, 0)
	s.cjs.Items[0].Namespace = ns
	s.jobs.Items[0].Namespace = ns
	setNamespacedSnapshot(&p.jobsStore, ns, s.jobs)
	observe := func(now time.Time) {
		s.cjs.Meta = p.snapshotMetaHot(now)
		setNamespacedSnapshot(&p.cjStore, ns, s.cjs)
		proj := m.canonicalDashboardSignals(p, NamespaceSnapshot{}, nil, NodesSnapshot{}, now)
		if err := store.AppendTrends(proj.historyBatch("contextA", "epoch")); err != nil {
			t.Fatal(err)
		}
	}
	observe(at)
	next := at.Add(m.EffectivePolicy(p.name).SnapshotTTL(ResourceKindJobs) + time.Second)
	observe(next)
	if got := canonicalQuery(t, store, next).ConfirmedChanges; got != 0 {
		t.Fatalf("expired Job verified a disappearance: %d", got)
	}
}

func TestCronJobBlockCalendar(t *testing.T) {
	parse := func(v string) int64 {
		x, e := time.Parse(time.RFC3339, v)
		if e != nil {
			t.Fatal(e)
		}
		return x.Unix()
	}
	start := parse("2025-03-08T12:00:00Z")
	now := parse("2025-03-10T08:00:00Z")
	d := int64(60)
	for _, tc := range []struct {
		name, spec, zone string
		deadline         *int64
		last, want       int64
	}{
		{"DST spring gap", "30 2 * * *", "America/New_York", nil, start, parse("2025-03-10T06:30:00Z")}, {"annual", "0 0 1 1 *", "UTC", nil, start, 0}, {"invalid zone", "0 0 * * *", "Local", nil, start, 0}, {"unknown timezone short window", "0 0 * * *", "", nil, start, 0}, {"expired deadline", "30 2 * * *", "America/New_York", &d, start, 0}, {"after last schedule", "0 0 * * *", "UTC", nil, now, 0}, {"bad cron", "0 70 * * *", "UTC", nil, start, 0}} {
		t.Run(tc.name, func(t *testing.T) {
			got, by := missedOccurrence(dto.CronJobDTO{LastScheduleTime: tc.last, StartingDeadlineSeconds: tc.deadline, TimeZone: tc.zone, Schedule: tc.spec}, start, now, now)
			if got != tc.want || by {
				t.Fatalf("got %d %t want %d", got, by, tc.want)
			}
		})
	}
}
