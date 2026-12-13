package dataplane

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"strings"
	"time"

	"k8s.io/apimachinery/pkg/util/validation"
)

// MCPSignal is the entire list/detail projection. Detector evidence, labels,
// annotations, raw UIDs and errors must never cross this boundary.
type MCPSignal struct {
	ID, Kind, Name, Severity, Rule, Freshness, VerifiedAt string
}

const (
	mcpSignalLimit     = 100
	mcpSignalScanLimit = 4096
)

type MCPSourceStatus struct {
	Freshness  string `json:"freshness"`
	ObservedAt string `json:"observedAt,omitempty"`
}
type MCPScan struct {
	Sources   map[string]MCPSourceStatus `json:"sources"`
	Skipped   int                        `json:"skipped"`
	Truncated bool                       `json:"scan.Truncated"`
}

func mcpObserved(meta SnapshotMetadata) string {
	if meta.ObservedAt.IsZero() {
		return ""
	}
	return meta.ObservedAt.UTC().Format(time.RFC3339)
}

// MCPSignals evaluates only single-resource workload rules against resident
// namespace cells. Truncated reports either output or input truncation.
func (m *manager) MCPSignals(ctx context.Context, contextName, namespace string) ([]MCPSignal, MCPScan, error) {
	if err := ctx.Err(); err != nil {
		return nil, MCPScan{}, err
	}
	if strings.TrimSpace(contextName) == "" || len(namespace) > 63 || len(validation.IsDNS1123Label(namespace)) != 0 {
		return nil, MCPScan{}, errors.New("explicit context and namespace required")
	}
	m.mu.RLock()
	p := m.planes[contextName]
	m.mu.RUnlock()
	if p == nil || p.name != contextName {
		return nil, MCPScan{}, errors.New("signal cache unavailable")
	}

	policy := p.currentPolicy()
	thresholds := signalThresholdsFromPolicy(policy)
	now := time.Now()
	var out []MCPSignal
	seen := make(map[string]bool)
	scanned := 0
	scan := MCPScan{Sources: map[string]MCPSourceStatus{"Pod": {Freshness: "missing"}, "Deployment": {Freshness: "missing"}, "Job": {Freshness: "missing"}}}
	// Charge even malformed or out-of-scope rows before running any detector.
	accept := func(ns, name, uid string) bool {
		scanned++
		if scanned > mcpSignalScanLimit {
			scan.Truncated = true
			return false
		}
		valid := ns == namespace && uid != "" && len(uid) <= 256 && len(name) <= 253 && len(validation.IsDNS1123Subdomain(name)) == 0
		if !valid {
			scan.Skipped++
		}
		return valid
	}
	collect := func(uid string, meta SnapshotMetadata, signals []ClusterDashboardSignal) {
		for _, s := range signals {
			if s.Namespace != namespace || s.Scope != "namespace" || s.SignalType == "" {
				continue
			}
			sum := sha256.Sum256([]byte(strings.Join([]string{contextName, namespace, s.Kind, s.Name, uid, s.SignalType}, "\x00")))
			id := hex.EncodeToString(sum[:])
			if seen[id] {
				continue
			}
			if len(out) == mcpSignalLimit {
				scan.Truncated = true
				return
			}
			seen[id] = true
			out = append(out, MCPSignal{
				ID: id, Kind: s.Kind, Name: s.Name, Severity: s.Severity, Rule: s.SignalType,
				Freshness: string(meta.Freshness), VerifiedAt: mcpObserved(meta),
			})
		}
	}

	// Do not use buildSnapshotSetForNamespace: it also reads Secrets and
	// cluster stores. Single-row views keep detector allocations bounded.
	if pods, ok := peekNamespacedSnapshot(&p.podsStore, namespace); ok {
		meta := mcpSignalMeta(pods, now, policy.SnapshotTTL(ResourceKindPods))
		scan.Sources["Pod"] = MCPSourceStatus{Freshness: string(meta.Freshness), ObservedAt: mcpObserved(meta)}
		for i, pod := range pods.Items {
			if scan.Truncated || ctx.Err() != nil {
				break
			}
			if !accept(pod.Namespace, pod.Name, pod.UID) {
				continue
			}
			set := dashboardSnapshotSet{podsOK: true, pods: PodsSnapshot{Items: pods.Items[i : i+1 : i+1]}, restartThreshold: thresholds.PodRestartCount}
			collect(pod.UID, meta, detectPodImagePullFailureSignals(now, namespace, set))
			collect(pod.UID, meta, detectPodCrashLoopWaitingSignals(now, namespace, set))
			collect(pod.UID, meta, detectPodUnschedulableSignals(now, namespace, set))
			collect(pod.UID, meta, detectPodRestartSignals(now, namespace, set))
		}
	}
	if deps, ok := peekNamespacedSnapshot(&p.depsStore, namespace); ok {
		meta := mcpSignalMeta(deps, now, policy.SnapshotTTL(ResourceKindDeployments))
		scan.Sources["Deployment"] = MCPSourceStatus{Freshness: string(meta.Freshness), ObservedAt: mcpObserved(meta)}
		for i, dep := range deps.Items {
			if scan.Truncated || ctx.Err() != nil {
				break
			}
			if !accept(dep.Namespace, dep.Name, dep.UID) {
				continue
			}
			set := dashboardSnapshotSet{depsOK: true, deps: DeploymentsSnapshot{Items: deps.Items[i : i+1 : i+1]}}
			collect(dep.UID, meta, detectDeploymentUnavailableSignals(now, namespace, set))
		}
	}
	if jobs, ok := peekNamespacedSnapshot(&p.jobsStore, namespace); ok {
		meta := mcpSignalMeta(jobs, now, policy.SnapshotTTL(ResourceKindJobs))
		scan.Sources["Job"] = MCPSourceStatus{Freshness: string(meta.Freshness), ObservedAt: mcpObserved(meta)}
		for i, job := range jobs.Items {
			if scan.Truncated || ctx.Err() != nil {
				break
			}
			if !accept(job.Namespace, job.Name, job.UID) {
				continue
			}
			set := dashboardSnapshotSet{jobsOK: true, jobs: JobsSnapshot{Items: jobs.Items[i : i+1 : i+1]}, longRunningJobDuration: thresholds.LongRunningJobDuration}
			collect(job.UID, meta, detectAbnormalJobSignals(now, namespace, set))
			collect(job.UID, meta, detectLongRunningJobSignals(now, namespace, set))
		}
	}
	if err := ctx.Err(); err != nil {
		return nil, MCPScan{}, err
	}
	return out, scan, nil
}

func mcpSignalMeta[T any](snap Snapshot[T], now time.Time, ttl time.Duration) SnapshotMetadata {
	meta := snap.Meta
	switch {
	case snap.restored || snap.Err != nil || now.Sub(meta.ObservedAt) >= ttl:
		meta.Freshness = FreshnessClassStale
	case meta.Freshness == FreshnessClassHot, meta.Freshness == FreshnessClassWarm, meta.Freshness == FreshnessClassCold, meta.Freshness == FreshnessClassStale:
	default:
		meta.Freshness = FreshnessClassUnknown
	}
	return meta
}
