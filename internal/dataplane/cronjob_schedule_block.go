package dataplane

import (
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/korex-labs/kview/v5/internal/kube/dto"
	"github.com/robfig/cron/v3"
)

type scheduleTTLs struct{ cronJobs, jobs, pods time.Duration }

func scheduleTTL(p DataplanePolicy) scheduleTTLs {
	return scheduleTTLs{p.SnapshotTTL(ResourceKindCronJobs), p.SnapshotTTL(ResourceKindJobs), p.SnapshotTTL(ResourceKindPods)}
}

func scheduleCellOK[T any](s Snapshot[T], now time.Time, ttls scheduleTTLs) bool {
	switch any(&s).(type) {
	case *CronJobsSnapshot:
		return scheduleCellFresh(s, now, ttls.cronJobs)
	case *JobsSnapshot:
		return scheduleCellFresh(s, now, ttls.jobs)
	case *PodsSnapshot:
		return scheduleCellFresh(s, now, ttls.pods)
	default:
		return false
	}
}

func scheduleCellFresh[T any](s Snapshot[T], now time.Time, ttl time.Duration) bool {
	m := s.Meta
	age := now.Sub(m.ObservedAt)
	return !s.restored && s.Err == nil && ttl > 0 && age >= 0 && age <= ttl && m.Freshness == FreshnessClassHot && m.Coverage == CoverageClassFull && m.Completeness == CompletenessClassComplete && m.Degradation == DegradationClassNone
}

// Preserve source generation and timestamp but use the detector's own observation
// contract for transition confidence; restored rows lack the active identity.
func scheduleSourceEvidence[T any](e canonicalSourceEvidence, s Snapshot[T], ok bool, now time.Time, ttl time.Duration) canonicalSourceEvidence {
	e.known = ok && scheduleCellFresh(s, now, ttl)
	e.priorComplete = false
	if e.known {
		e.status = "available"
	} else if e.status == "available" {
		if now.Sub(s.Meta.ObservedAt) > ttl {
			e.status = "source-stale"
		} else {
			e.status = "source-partial"
		}
	}
	return e
}

// Find one eligible occurrence, not the number of missed runs. Work does not
// depend on the number of minutes since the previous Job started.
func missedOccurrence(c dto.CronJobDTO, start, observed, latest int64) (int64, bool) {
	if c.LastScheduleTime <= 0 || start <= 0 {
		return 0, false
	}
	after := max(start, c.LastScheduleTime)
	if d := c.StartingDeadlineSeconds; d != nil {
		if *d <= 0 {
			return 0, false
		}
		after = max(after, latest-*d)
	}
	if after >= observed {
		return 0, false
	}
	fields := strings.Fields(c.Schedule)
	if len(fields) != 5 || strings.Contains(c.Schedule, "=") {
		return 0, false
	}
	loc := time.UTC
	if c.TimeZone != "" {
		if c.TimeZone == "Local" {
			return 0, false
		}
		var err error
		loc, err = time.LoadLocation(c.TimeZone)
		if err != nil {
			return 0, false
		}
	}
	sched, err := cron.ParseStandard(c.Schedule)
	if err != nil {
		return 0, false
	}
	if c.TimeZone == "" {
		// With unrestricted day-of-month/month, every valid five-field schedule
		// repeats at least weekly in controller wall time. Three full weeks give
		// room for a skipped local date/hour and offset extremes. Report only a
		// conservative upper bound; never substitute the viewer's local timezone.
		if fields[2] != "*" || fields[3] != "*" {
			return 0, false
		}
		const horizon = int64(21 * 24 * 60 * 60)
		if observed-after <= horizon {
			return 0, false
		}
		return after + horizon, true
	}
	next := sched.Next(time.Unix(after, 0).In(loc))
	if next.IsZero() || next.Unix() >= observed {
		return 0, false
	}
	return next.Unix(), false
}

type blockID struct{ name, uid string }

func controllerID(owners []dto.ResourceOwnerReferenceDTO, kind string) blockID {
	for _, o := range owners {
		if o.Controller != nil && *o.Controller && o.Kind == kind && o.APIVersion == "batch/v1" && o.Name != "" && o.UID != "" {
			return blockID{o.Name, o.UID}
		}
	}
	return blockID{}
}

func scheduleBlocks(now time.Time, ns string, s dashboardSnapshotSet) map[blockID]*dto.CronJobScheduleBlock {
	if !s.cjsOK || !s.jobsOK || !scheduleCellOK(s.cjs, now, s.scheduleEvidenceTTL) || !scheduleCellOK(s.jobs, now, s.scheduleEvidenceTTL) {
		return nil
	}
	// Index only Jobs referenced by an eligible CronJob, not every Job or Pod.
	parents := make(map[blockID]*dto.CronJobDTO)
	for i := range s.cjs.Items {
		c := &s.cjs.Items[i]
		if c.Namespace == ns && !c.Suspend && c.Active == 1 && c.Name != "" && c.UID != "" && c.ActiveJobName != "" && c.ActiveJobUID != "" {
			parents[blockID{c.ActiveJobName, c.ActiveJobUID}] = c
		}
	}
	if len(parents) == 0 {
		return nil
	}
	observed := min(s.cjs.Meta.ObservedAt.Unix(), s.jobs.Meta.ObservedAt.Unix())
	latest := max(s.cjs.Meta.ObservedAt.Unix(), s.jobs.Meta.ObservedAt.Unix())
	out := make(map[blockID]*dto.CronJobScheduleBlock)
	byJob := make(map[blockID]*dto.CronJobScheduleBlock)
	for i := range s.jobs.Items {
		j := &s.jobs.Items[i]
		job := blockID{j.Name, j.UID}
		c := parents[job]
		if c == nil || j.Namespace != ns || j.Status != "Running" || j.Active <= 0 || j.RunningSince <= 0 {
			continue
		}
		parent := blockID{c.Name, c.UID}
		if controllerID(j.Owners, "CronJob") != parent {
			continue
		}
		at, by := missedOccurrence(*c, j.RunningSince, observed, latest)
		if at == 0 {
			continue
		}
		block := &dto.CronJobScheduleBlock{JobName: j.Name, JobUID: j.UID, JobStartedAt: j.RunningSince, MissedScheduleAt: at, MissedScheduleBy: by}
		out[parent] = block
		byJob[job] = block
	}
	// Pod evidence explains the blocker, it does not establish the missed run.
	if len(byJob) == 0 || !s.podsOK || !scheduleCellOK(s.pods, now, s.scheduleEvidenceTTL) {
		return out
	}
	for i := range s.pods.Items {
		p := &s.pods.Items[i]
		if p.Namespace != ns || p.Terminating || p.Name == "" || p.UID == "" || p.Phase != "Pending" {
			continue
		}
		block := byJob[controllerID(p.Owners, "Job")]
		if block != nil && (block.PodName == "" || p.Name < block.PodName) && slices.Contains(p.ContainerWaitingReasons, "ImagePullBackOff") {
			block.PodName, block.PodUID, block.PodReason = p.Name, p.UID, "ImagePullBackOff"
		}
	}

	return out
}

func (p *clusterPlane) withScheduleBlocks(ns string, cjs CronJobsSnapshot) CronJobsSnapshot {
	s := dashboardSnapshotSet{cjs: cjs, cjsOK: true, scheduleEvidenceTTL: scheduleTTL(p.currentPolicy())}
	s.jobs, s.jobsOK = peekNamespacedSnapshot(&p.jobsStore, ns)
	s.pods, s.podsOK = peekNamespacedSnapshot(&p.podsStore, ns)
	blocks := scheduleBlocks(time.Now(), ns, s)
	if len(blocks) > 0 {
		cjs.Items = slices.Clone(cjs.Items)
		for i, c := range cjs.Items {
			cjs.Items[i].ScheduleBlock = blocks[blockID{c.Name, c.UID}]
		}
	}
	return cjs
}

func detectCronJobScheduleBlocked(now time.Time, ns string, s dashboardSnapshotSet) []ClusterDashboardSignal {
	blocks := scheduleBlocks(now, ns, s)
	var out []ClusterDashboardSignal
	for _, c := range s.cjs.Items {
		b := blocks[blockID{c.Name, c.UID}]
		if b == nil || c.Namespace != ns {
			continue
		}
		// A just-due occurrence is factual status, not yet an attention signal.
		observed := min(s.cjs.Meta.ObservedAt.Unix(), s.jobs.Meta.ObservedAt.Unix())
		if observed-b.MissedScheduleAt < 10 {
			continue
		}
		f := dashboardSignalItem("cronjob_schedule_blocked", "CronJob", ns, c.Name, "medium", 65, "Job active past scheduled time", "high", "cronjobs")
		when := "at"
		if b.MissedScheduleBy {
			when = "by"
		}
		f.ActualData = fmt.Sprintf("Job %s (%s) started %d; run due %s %d", b.JobName, b.JobUID, b.JobStartedAt, when, b.MissedScheduleAt)
		if b.PodUID != "" {
			f.ActualData += fmt.Sprintf("; Pod %s (%s): %s", b.PodName, b.PodUID, b.PodReason)
		}
		out = append(out, f)
	}
	return out
}
