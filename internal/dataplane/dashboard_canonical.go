package dataplane

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"reflect"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/korex-labs/kview/v5/internal/kube/dto"
	"github.com/korex-labs/kview/v5/internal/localhistory"
)

// canonicalDashboardProjection owns fresh slices, never cache DTOs. Its population
// is the Dashboard population BEFORE presentation limits, not history admission.
// No recurrence mutation, plane creation, scheduler, hydration or client reads.
type canonicalDashboardProjection struct {
	podScopes             []string
	capturePod            func(string) localhistory.PodObservation
	at                    time.Time
	items, suppressed     []ClusterDashboardSignal
	suppression           SignalSuppressionSummary
	namespaces            []string
	policy, revision      string
	suppressionPolicy     map[string]string
	sourceAt              time.Time
	coverage              string
	sources               map[string]canonicalSourceEvidence
	identities            map[string]string
	nodes                 map[string]string
	placement             map[string]string
	nodePressureEvaluated bool
}

func (projection canonicalDashboardProjection) dashboardSummary(limit int, opts ClusterDashboardListOptions) ClusterDashboardSignalsPanel {
	opts.signalNodeKey = projection.signalNodeKey
	// The panel needs ordered items, not the per-resource drilldown index.
	// summarizeDashboardSignals copies non-empty input before sorting.
	panel := summarizeDashboardSignals(projection.items, limit, opts)
	panel.Suppressed = projection.suppression
	panel.SuppressedItems = suppressionProjectionSample(projection.suppressed)
	return panel
}

func (projection canonicalDashboardProjection) signalNodeKey(s ClusterDashboardSignal) string {
	kind, name := signalIdentityKind(s), signalIdentityName(s)
	if kind == "Node" {
		return projection.nodes[name]
	}
	if kind != "Pod" || s.Scope == "cluster" {
		return ""
	}
	return projection.nodes[projection.placement[canonicalKey(s.Namespace, kind, name)]]
}

func canonicalKey(parts ...string) string { b, _ := json.Marshal(parts); return string(b) }
func canonicalHash(v any) string {
	b, _ := json.Marshal(v)
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:])
}

type canonicalSourceEvidence struct {
	at            time.Time
	generation    string
	priorComplete bool
	known         bool
	status        string
}

// Transition confidence follows consulted sources, never unrelated caches or
// node placement. Active population continues to use the Dashboard unchanged.
var canonicalDependencyKinds = map[string]string{
	"scheduleCronJob": "ScheduleCronJob", "scheduleJob": "ScheduleJob",
	"podSelectorEvidence": "PodSelectorEvidence", "endpointEvidence": "EndpointEvidence", "backendEvidence": "BackendEvidence", "portEvidence": "PortEvidence",
	"pods": "Pod", "deps": "Deployment", "ds": "DaemonSet", "sts": "StatefulSet", "rs": "ReplicaSet", "jobs": "Job", "cjs": "CronJob", "hpas": "HorizontalPodAutoscaler", "svcs": "Service", "ings": "Ingress", "pvcs": "PersistentVolumeClaim", "pvs": "PersistentVolume", "cms": "ConfigMap", "secs": "Secret", "sas": "ServiceAccount", "roles": "Role", "roleBindings": "RoleBinding", "helm": "HelmRelease", "quotas": "ResourceQuota", "podMetrics": "PodMetrics",
}

func (projection canonicalDashboardProjection) domainEvidence(ns, rule string) canonicalSourceEvidence {
	deps := trendDependencies[rule]
	if len(deps) == 0 {
		for _, detector := range dashboardSignalDetectors {
			for _, additional := range detector.AdditionalTypes {
				if additional == rule {
					deps = trendDependencies[detector.Type]
				}
			}
		}
	}
	kinds := make([]string, 0, len(deps))
	for _, dep := range deps {
		kinds = append(kinds, canonicalDependencyKinds[dep])
	}
	if rule == "node_resource_pressure" {
		if !projection.nodePressureEvaluated {
			return canonicalSourceEvidence{status: "domain-not-observed"}
		}
		kinds = []string{"Node", "NodeMetrics"}
	}
	e := canonicalSourceEvidence{priorComplete: len(kinds) > 0, known: len(kinds) > 0, status: "available"}
	if len(kinds) == 0 {
		e.status = "source-unknown"
	}
	for _, kind := range kinds {
		scope := ns
		if kind == "PersistentVolume" || kind == "Node" || kind == "NodeMetrics" {
			scope = ""
		}
		s := projection.sources[canonicalKey(scope, kind)]
		e.priorComplete = e.priorComplete && (s.known || s.priorComplete)
		e.known = e.known && s.known
		if !s.known && e.status == "available" {
			e.status = s.status
			if e.status == "" {
				e.status = "source-missing"
			}
		}
		if e.at.IsZero() || (!s.at.IsZero() && s.at.Before(e.at)) {
			e.at = s.at
		}
		e.generation = canonicalHash([]string{e.generation, s.generation})
	}
	return e
}

func canonicalSnapshotIdentity[I any](out *canonicalDashboardProjection, s Snapshot[I], ok bool, ns, kind string) {
	if out.sources == nil {
		out.sources = map[string]canonicalSourceEvidence{}
	}
	_, valid := historyPublishedMetadata(s)
	status := "available"
	switch {
	case s.Meta.ObservedAt.IsZero():
		status = "source-missing"
	case s.restored:
		status = "source-restored"
	case s.Err != nil:
		status = "source-error"
	case !ok:
		status = "source-missing"
	case s.Meta.ObservedAt.After(out.at):
		status = "source-clock"
	case out.at.Sub(s.Meta.ObservedAt) > 15*time.Minute || s.Meta.Freshness != FreshnessClassHot:
		status = "source-stale"
	case !valid:
		status = "source-partial"
	}
	out.sources[canonicalKey(ns, kind)] = canonicalSourceEvidence{priorComplete: s.restored && s.restoredComplete && ok && s.Err == nil && !s.Meta.ObservedAt.After(out.at), at: s.Meta.ObservedAt, generation: canonicalHash([]any{s.Meta.Revision, s.Meta.ObservedAt}), known: status == "available", status: status}
	if !ok {
		return
	}
	if !s.Meta.ObservedAt.IsZero() && (out.sourceAt.IsZero() || s.Meta.ObservedAt.Before(out.sourceAt)) {
		out.sourceAt = s.Meta.ObservedAt
	}
	out.revision = canonicalHash([]string{out.revision, ns, kind, strconv.FormatUint(s.Meta.Revision, 10), formatSnapshotTime(s.Meta.ObservedAt)})
	// Identity evidence can improve transition confidence, never remove active rows.
	uids := map[string]string{}
	meta := s.RelationshipMetadata
	validSidecar := meta != nil && meta.Version == dto.ResourceRelationshipSnapshotMetadataVersion && meta.SourceItems == len(s.Items) && meta.EvidenceRecords == len(s.Relationships)
	for _, r := range s.Relationships {
		if validSidecar && r.Version == dto.ResourceRelationshipRecordVersion && r.Resource.Validate() == nil && r.Resource.Namespace == ns && trendSidecarKind(r.Resource, kind) && r.Resource.UID != "" && len(r.Resource.UID) <= 512 {
			key := r.Resource.Name
			if prior, exists := uids[key]; exists && prior != r.Resource.UID {
				uids[key] = ""
			} else if !exists {
				uids[key] = r.Resource.UID
			}
		}
	}
	for _, item := range s.Items {
		v := reflect.ValueOf(item)
		if v.Kind() != reflect.Struct {
			continue
		}
		n := v.FieldByName("Name")
		if !n.IsValid() || n.Kind() != reflect.String {
			continue
		}
		uid := uids[n.String()]
		if f := v.FieldByName("UID"); f.IsValid() && f.Kind() == reflect.String && f.String() != "" {
			if candidate, exists := uids[n.String()]; exists && candidate != f.String() {
				uid = ""
			} else {
				uid = f.String()
			}
		}
		if len(uid) > 512 {
			uid = ""
		}
		key := canonicalKey(ns, kind, n.String())
		if prior, exists := out.identities[key]; exists && prior != uid {
			uid = ""
		}
		out.identities[key] = uid
		if kind == "Node" {
			if uid == "" {
				delete(out.nodes, n.String())
			} else {
				out.nodes[n.String()] = localhistory.TrendNodeKey(n.String(), uid)
			}
		}
		if kind == "Pod" {
			if f := v.FieldByName("Node"); f.IsValid() && f.Kind() == reflect.String {
				out.placement[key] = f.String()
			}
		}
	}
}

func (m *manager) canonicalDashboardSignals(p *clusterPlane, _ NamespaceSnapshot, _ []string, _ NodesSnapshot, at time.Time) canonicalDashboardProjection {
	p = captureCanonicalPlane(p)
	namespaces, _ := peekClusterSnapshot(&p.nsStore)
	nodes, _ := peekClusterSnapshot(&p.nodesStore)
	names := make([]string, 0, len(namespaces.Items))
	for _, ns := range namespaces.Items {
		names = append(names, ns.Name)
	}
	sort.Strings(names)
	out := canonicalDashboardProjection{at: at, identities: map[string]string{}, nodes: map[string]string{}, placement: map[string]string{}, coverage: "complete"}
	policy := m.EffectivePolicy(p.name)
	p.policy = func() DataplanePolicy { return policy } // Use this policy snapshot on the private captured plane.
	thresholds := signalThresholdsFromPolicy(policy)
	out.namespaces = visibleNamespacesWithCachedDataplaneLists(p, names)
	out.podScopes = names[:min(len(names), localhistory.PodObservationLimit)]
	out.capturePod = podObservationCapture(names, p.nsStore.snap, p.podsStore.snaps, at)
	if namespaces.Meta.ObservedAt.IsZero() || len(out.namespaces) != len(names) || p.persistHydrating.Load() || p.persistHydrationPartial.Load() {
		out.coverage = "partial"
	}
	metadata := namespaceSignalMetadataIndex(namespaces)
	raw := []ClusterDashboardSignal{}
	// Match the existing Dashboard's early-empty population exactly.
	if len(names) > 0 && len(out.namespaces) > 0 {
		for _, ns := range out.namespaces {
			s := buildSnapshotSetForNamespace(p, ns, thresholds)
			raw = append(raw, applySignalPolicy(enrichSignalsFromMetadataIndex(detectDashboardSignals(at, ns, s), metadata), policy, p.name)...)
			canonicalSnapshotIdentity(&out, s.pods, s.podsOK, ns, "Pod")
			// A full Pod LIST can survive hydration without its in-memory labels.
			// Only the Service rules that actually consult selectors need those labels.
			selectorEvidence := out.sources[canonicalKey(ns, "Pod")]
			if slices.ContainsFunc(s.svcs.Items, func(svc dto.ServiceListItemDTO) bool { return svc.Type != "ExternalName" && len(svc.Selector) > 0 }) &&
				slices.ContainsFunc(s.pods.Items, func(pod dto.PodListItemDTO) bool { return !pod.LabelsObserved }) {
				selectorEvidence.known, selectorEvidence.priorComplete = false, false
				selectorEvidence.status = "source-partial"
			}
			out.sources[canonicalKey(ns, "PodSelectorEvidence")] = selectorEvidence
			canonicalSnapshotIdentity(&out, s.deps, s.depsOK, ns, "Deployment")
			canonicalSnapshotIdentity(&out, s.ds, s.dsOK, ns, "DaemonSet")
			canonicalSnapshotIdentity(&out, s.sts, s.stsOK, ns, "StatefulSet")
			canonicalSnapshotIdentity(&out, s.rs, s.rsOK, ns, "ReplicaSet")
			canonicalSnapshotIdentity(&out, s.jobs, s.jobsOK, ns, "Job")
			canonicalSnapshotIdentity(&out, s.cjs, s.cjsOK, ns, "CronJob")
			out.sources[canonicalKey(ns, "ScheduleCronJob")] = scheduleSourceEvidence(out.sources[canonicalKey(ns, "CronJob")], s.cjs, s.cjsOK, at, s.scheduleEvidenceTTL.cronJobs)
			out.sources[canonicalKey(ns, "ScheduleJob")] = scheduleSourceEvidence(out.sources[canonicalKey(ns, "Job")], s.jobs, s.jobsOK, at, s.scheduleEvidenceTTL.jobs)
			canonicalSnapshotIdentity(&out, s.hpas, s.hpasOK, ns, "HorizontalPodAutoscaler")
			canonicalSnapshotIdentity(&out, s.svcs, s.svcsOK, ns, "Service")
			canonicalSnapshotIdentity(&out, s.ings, s.ingsOK, ns, "Ingress")
			// Successful primary LISTs do not prove auxiliary endpoint, port or route observation.
			connectivitySource := func(source, dest string, partial bool) {
				e := out.sources[canonicalKey(ns, source)]
				if partial {
					e.known, e.priorComplete, e.status = false, false, "source-partial"
				}
				out.sources[canonicalKey(ns, dest)] = e
			}
			connectivitySource("Service", "EndpointEvidence", slices.ContainsFunc(s.svcs.Items, func(v dto.ServiceListItemDTO) bool {
				return v.Type != "ExternalName" && v.EndpointCoverage != "complete"
			}))
			connectivitySource("Service", "PortEvidence", slices.ContainsFunc(s.svcs.Items, func(v dto.ServiceListItemDTO) bool { return !v.PortsObserved }))
			connectivitySource("Ingress", "BackendEvidence", slices.ContainsFunc(s.ings.Items, func(v dto.IngressListItemDTO) bool { return !v.BackendsObserved }))
			canonicalSnapshotIdentity(&out, s.pvcs, s.pvcsOK, ns, "PersistentVolumeClaim")
			canonicalSnapshotIdentity(&out, s.pvs, s.pvsOK, "", "PersistentVolume")
			canonicalSnapshotIdentity(&out, s.cms, s.cmsOK, ns, "ConfigMap")
			canonicalSnapshotIdentity(&out, s.secs, s.secsOK, ns, "Secret")
			canonicalSnapshotIdentity(&out, s.sas, s.sasOK, ns, "ServiceAccount")
			canonicalSnapshotIdentity(&out, s.roles, s.rolesOK, ns, "Role")
			canonicalSnapshotIdentity(&out, s.roleBindings, s.roleBindingsOK, ns, "RoleBinding")
			canonicalSnapshotIdentity(&out, s.helmReleases, s.helmOK, ns, "HelmRelease")
			canonicalSnapshotIdentity(&out, s.resourceQuotas, s.quotasOK, ns, "ResourceQuota")
			canonicalSnapshotIdentity(&out, s.limitRanges, s.limitRangesOK, ns, "LimitRange")
			canonicalSnapshotIdentity(&out, s.customResources, s.customResourcesOK, ns, "CustomResource")
			canonicalSnapshotIdentity(&out, s.podMetrics, s.podMetricsOK, ns, "PodMetrics")
		}
		raw = append(raw, applySignalPolicy(enrichNodeSignalMetadata(detectNodeResourcePressureSignals(at, p, nodes, thresholds.NodeResourcePressurePct), nodes), policy, p.name)...)
		out.nodePressureEvaluated = true
	}
	canonicalSnapshotIdentity(&out, nodes, !nodes.Meta.ObservedAt.IsZero(), "", "Node")
	canonicalSnapshotIdentity(&out, p.nodeMetricsStore.snap, !p.nodeMetricsStore.snap.Meta.ObservedAt.IsZero(), "", "NodeMetrics")
	for i := range raw {
		raw[i].HistoryKey = signalHistoryIdentity(raw[i])
	}
	m.signalSuppressionsMu.RLock()
	records := make(map[string]SignalSuppressionRecord, len(m.signalSuppressions[p.name]))
	for key, record := range m.signalSuppressions[p.name] {
		if normalized, ok := normalizeImportedSignalSuppression(record, at); ok {
			records[key] = normalized
		}
	}
	m.signalSuppressionsMu.RUnlock()
	out.items, out.suppressed, out.suppression = projectPreparedSignalSuppressions(raw, records, at)
	// Include suppression configuration, not suppressed membership: evidence changes
	// may legitimately end until-changed suppression and are not policy changes.
	// Unrecognized identity formats remain a common gate until their scope is known.
	grouped := map[string]map[string]SignalSuppressionRecord{}
	common := map[string]SignalSuppressionRecord{}
	for key, record := range records {
		domain, ok := suppressionDomainKey(key)
		if !ok {
			common[key] = record
			continue
		}
		if grouped[domain] == nil {
			grouped[domain] = map[string]SignalSuppressionRecord{}
		}
		grouped[domain][key] = record
	}
	out.policy = canonicalHash([]any{"dashboard-canonical-v1", policy.Signals, common})
	out.suppressionPolicy = make(map[string]string, len(grouped))
	for domain, entries := range grouped {
		out.suppressionPolicy[domain] = canonicalHash(entries)
	}
	return out
}

// Mirror signalHistoryIdentity and the quota/ingress detector-specific keys.
// Index configuration, not just currently visible signals: a suppressed resource
// may be absent on either side of the comparison.
func suppressionDomainKey(key string) (string, bool) {
	parts := strings.SplitN(key, "|", 5)
	if len(parts) < 3 || parts[0] == "" {
		return "", false
	}
	if parts[0] == "resource_quota_pressure" && len(parts) == 4 {
		return canonicalKey(parts[1], parts[0]), true
	}
	switch parts[1] {
	case "namespace":
		if len(parts) == 5 {
			return canonicalKey(parts[2], parts[0]), true
		}
	case "cluster":
		return canonicalKey("", parts[0]), true
	}
	return "", false
}

// Full context consent is already checked by the collector. Scopes used by the
// former independent evaluator deliberately do not select this population.
func (m *manager) canonicalHistoryBatch(ctx context.Context, name, epoch string, at time.Time) localhistory.TrendBatch {
	b := localhistory.TrendBatch{Context: name, Epoch: epoch, At: at, Policy: "dashboard-canonical-v1", FullProjection: true, Diagnostics: localhistory.TrendDiagnostics{Reasons: map[string]int{}}}
	m.mu.RLock()
	p := m.planes[name]
	m.mu.RUnlock()
	if p == nil || ctx.Err() != nil {
		b.Policy = "" // reject ingestion, retaining the previous durable projection
		b.Diagnostics.Reasons["canonical-source-unavailable"] = 1
		return b
	}
	ns, _ := peekClusterSnapshot(&p.nsStore)
	nodes, _ := peekClusterSnapshot(&p.nodesStore)
	names := make([]string, 0, len(ns.Items))
	for _, n := range ns.Items {
		names = append(names, n.Name)
	}
	sort.Strings(names)
	projection := m.canonicalDashboardSignals(p, ns, names, nodes, at)
	return projection.historyBatch(name, epoch)
}

// Both consumers may use this exact captured generation, even after cache writes.
func (projection canonicalDashboardProjection) historyBatch(name, epoch string) localhistory.TrendBatch {
	at := projection.at
	b := localhistory.TrendBatch{Context: name, Epoch: epoch, At: at, FullProjection: true, Diagnostics: localhistory.TrendDiagnostics{Reasons: map[string]int{}}}
	b.Policy = projection.policy
	b.PodObservationScopes, b.CapturePodObservation = projection.podScopes, projection.capturePod
	b.AbsentDomainEvidence = func(namespace, rule string) (string, time.Time, string) {
		e := projection.domainEvidence(namespace, rule)
		return e.status, e.at, projection.suppressionPolicy[canonicalKey(namespace, rule)]
	}
	b.Diagnostics.EligibleScopes, b.Diagnostics.EvaluatedScopes = len(projection.namespaces), len(projection.namespaces)
	if projection.coverage != "complete" {
		b.Diagnostics.Reasons["dashboard-population-partial"] = 1
	}
	domains := map[string]*localhistory.TrendDomain{}
	domain := func(ns, rule string) *localhistory.TrendDomain {
		key := canonicalKey(ns, rule)
		if domains[key] == nil {
			evidence := projection.domainEvidence(ns, rule)
			at := evidence.at
			if at.IsZero() {
				at = projection.sourceAt
			}
			domains[key] = &localhistory.TrendDomain{Namespace: ns, Rule: rule, PolicyFingerprint: projection.suppressionPolicy[key], Complete: true, SourceAt: at, Generation: evidence.generation, RestoredComplete: evidence.priorComplete && !evidence.known, TransitionsUnknown: !evidence.known, SourceStatus: evidence.status, EvidenceAt: evidence.at, CachedPopulation: true}
		}
		return domains[key]
	}
	// Empty registered rule groups remain observed zero, not missing history.
	for _, d := range dashboardSignalDetectors {
		for _, rule := range append([]string{d.Type}, d.AdditionalTypes...) {
			domain("", rule)
			// Empty complete domains prove disappearance of the last signal.
			for _, ns := range projection.namespaces {
				if e := projection.domainEvidence(ns, rule); e.known || e.priorComplete {
					domain(ns, rule)
				}
			}
			b.Diagnostics.SupportedRules = append(b.Diagnostics.SupportedRules, rule)
		}
	}
	domain("", "node_resource_pressure")
	b.Diagnostics.SupportedRules = append(b.Diagnostics.SupportedRules, "node_resource_pressure")
	supported := map[string]bool{}
	for _, rule := range b.Diagnostics.SupportedRules {
		supported[rule] = true
	}
	for rule := range dashboardSignalDefinitions {
		if !supported[rule] {
			b.Diagnostics.UnsupportedRules = append(b.Diagnostics.UnsupportedRules, rule)
		}
	}
	sort.Strings(b.Diagnostics.SupportedRules)
	sort.Strings(b.Diagnostics.UnsupportedRules)
	occurrences := map[string]int{}
	compact := len(projection.items) > localhistory.TrendMaxSignals
	aggregates := map[string]map[string]int{}
	for _, s := range projection.items {
		ns := s.Namespace
		if s.Scope == "cluster" {
			ns = ""
		}
		d := domain(ns, s.SignalType)
		resource := canonicalKey(ns, signalIdentityKind(s), signalIdentityName(s))
		uid := projection.identities[resource]
		node := projection.signalNodeKey(s)
		if ns != "" && node == "" {
			b.Diagnostics.Reasons["node-membership-unknown"]++
		}
		if compact {
			key := canonicalKey(ns, s.SignalType)
			if aggregates[key] == nil {
				aggregates[key] = map[string]int{}
			}
			aggregates[key][canonicalKey(s.Severity, node)]++
			d.TransitionsUnknown = true
			d.RestoredComplete = false
			d.SourceStatus = "identity-compacted"
			continue
		}
		identity := canonicalKey(s.HistoryKey, uid)
		occurrence := occurrences[identity]
		occurrences[identity]++
		d.Signals = append(d.Signals, localhistory.TrendSignal{ResourceUID: uid, ID: canonicalHash([]string{identity, strconv.Itoa(occurrence)}), IdentityKey: canonicalHash(s.HistoryKey), IdentityKnown: uid != "", Severity: s.Severity, Node: node})
	}
	for key, counts := range aggregates {
		d := domains[key]
		for group, count := range counts {
			var fields []string
			_ = json.Unmarshal([]byte(group), &fields)
			d.Signals = append(d.Signals, localhistory.TrendSignal{ID: canonicalHash(group), Severity: fields[0], Node: fields[1], Multiplicity: count})
		}
	}
	if compact {
		b.Diagnostics.Reasons["canonical-identity-cap"] = 1
	}
	keys := make([]string, 0, len(domains))
	for key := range domains {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	for _, key := range keys {
		d := domains[key]
		sort.Slice(d.Signals, func(i, j int) bool { return d.Signals[i].ID < d.Signals[j].ID })
		// Generation describes consulted source publications, not detector output.
		// Population coverage is not transition evidence for this domain. A cold
		// unrelated namespace (or partial hydration elsewhere) cannot veto a
		// fresh, complete source with known identities. The reducer still marks
		// aggregate coverage partial, preserving confirmed changes as a subtotal.
		if d.SourceAt.IsZero() || at.Sub(d.SourceAt) > 15*time.Minute {
			d.TransitionsUnknown = true
		}
		b.Domains = append(b.Domains, *d)
	}
	return b
}
