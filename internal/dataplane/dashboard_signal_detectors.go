package dataplane

import (
	"encoding/binary"
	"fmt"
	"maps"
	"slices"
	"sort"
	"strings"
	"time"

	"k8s.io/apimachinery/pkg/labels"

	"github.com/korex-labs/kview/v5/internal/kube/dto"
	"github.com/korex-labs/kview/v5/internal/kube/resource/horizontalpodautoscalers"
)

type dashboardSignalDetector struct {
	Type            string
	AdditionalTypes []string
	Detect          func(now time.Time, namespace string, snapshots dashboardSnapshotSet) []ClusterDashboardSignal
}

var dashboardSignalDetectors = []dashboardSignalDetector{
	{Type: "empty_namespace", Detect: detectEmptyNamespaceSignals},
	{Type: "pod_image_pull_failure", Detect: detectPodImagePullFailureSignals},
	{Type: "pod_crash_loop_waiting", Detect: detectPodCrashLoopWaitingSignals},
	{Type: "pod_unschedulable", Detect: detectPodUnschedulableSignals},
	{Type: "pod_restarts", Detect: detectPodRestartSignals},
	{Type: "deployment_unavailable", Detect: detectDeploymentUnavailableSignals},
	{Type: "abnormal_job", Detect: detectAbnormalJobSignals},
	{Type: "long_running_job", Detect: detectLongRunningJobSignals},
	{Type: "abnormal_cronjob", Detect: detectAbnormalCronJobSignals},
	{Type: "cronjob_schedule_blocked", Detect: detectCronJobScheduleBlocked},
	{Type: "cronjob_no_recent_success", Detect: detectCronJobNoRecentSuccessSignals},
	{Type: "hpa_needs_attention", Detect: detectHPANeedsAttentionSignals},
	{Type: "stale_transitional_helm_release", Detect: detectStaleTransitionalHelmReleaseSignals},
	{Type: "service_no_matching_cached_pods", AdditionalTypes: []string{"service_no_ready_endpoints"}, Detect: detectServiceConnectivitySignals},
	{Type: "ingress_pending_address", Detect: detectIngressPendingAddressSignals},
	{Type: "ingress_needs_attention", Detect: detectIngressNeedsAttentionSignals},
	// One indexed join emits the three concrete backend-integrity signal types.
	{Type: "ingress_backend_service_missing", AdditionalTypes: []string{"ingress_backend_port_missing", "ingress_backend_no_ready_endpoints"}, Detect: detectIngressBackendIntegritySignals},
	{Type: "pvc_needs_attention", Detect: detectPVCNeedsAttentionSignals},
	{Type: "pvc_node_bound_storage", Detect: detectPVCNodeBoundStorageSignals},
	{Type: "role_permission_surface", Detect: detectRolePermissionSurfaceSignals},
	{Type: "rolebinding_subject_surface", Detect: detectRoleBindingSubjectSurfaceSignals},
	{Type: "resource_quota_pressure", Detect: detectResourceQuotaPressureSignals},
	{Type: "empty_configmap", Detect: detectEmptyConfigMapSignals},
	{Type: "empty_secret", Detect: detectEmptySecretSignals},
	{Type: "potentially_unused_pvc", Detect: detectPotentiallyUnusedPVCSignals},
	{Type: "potentially_unused_serviceaccount", Detect: detectPotentiallyUnusedServiceAccountSignals},
	{Type: "container_near_limit", Detect: detectContainerNearLimitSignals},
}

func detectEmptyNamespaceSignals(_ time.Time, ns string, s dashboardSnapshotSet) []ClusterDashboardSignal {
	if !isEmptyLookingNamespace(s) {
		return nil
	}
	return []ClusterDashboardSignal{
		dashboardSignalItem("empty_namespace", "Namespace", ns, "", "medium", 70, "No workload, network, storage, or Helm resources in cached snapshots.", "medium", "namespaces"),
	}
}

func detectPodRestartSignals(_ time.Time, ns string, s dashboardSnapshotSet) []ClusterDashboardSignal {
	if !s.podsOK {
		return nil
	}
	var out []ClusterDashboardSignal
	threshold := s.restartThreshold
	if threshold <= 0 {
		threshold = signalRestartMinThreshold
	}
	for _, p := range s.pods.Items {
		if p.Restarts >= threshold {
			out = append(out, dashboardPodRestartSignal(ns, p, threshold))
		}
	}
	return out
}

func detectPodImagePullFailureSignals(_ time.Time, ns string, s dashboardSnapshotSet) []ClusterDashboardSignal {
	if !s.podsOK {
		return nil
	}
	var out []ClusterDashboardSignal
	for _, p := range s.pods.Items {
		reasons := podWaitingReasonsMatching(p.ContainerWaitingReasons, isImagePullFailureReason)
		if len(reasons) == 0 {
			continue
		}
		f := dashboardSignalItem("pod_image_pull_failure", "Pod", ns, p.Name, "high", 91, "Pod has containers waiting on image pull failures.", "high", "pods")
		f.ActualData = "waiting reason(s): " + strings.Join(reasons, ", ")
		f.CalculatedData = "container status waiting reason indicates image pull or registry access failure"
		out = append(out, f)
	}
	return out
}

func detectPodCrashLoopWaitingSignals(_ time.Time, ns string, s dashboardSnapshotSet) []ClusterDashboardSignal {
	if !s.podsOK {
		return nil
	}
	var out []ClusterDashboardSignal
	for _, p := range s.pods.Items {
		if !podHasWaitingReason(p.ContainerWaitingReasons, "CrashLoopBackOff") {
			continue
		}
		f := dashboardSignalItem("pod_crash_loop_waiting", "Pod", ns, p.Name, "high", 89, "Pod has containers waiting in CrashLoopBackOff.", "high", "pods")
		f.ActualData = fmt.Sprintf("waiting reason CrashLoopBackOff, %d restart%s", p.Restarts, pluralSuffix(int(p.Restarts)))
		f.CalculatedData = "container status waiting reason is CrashLoopBackOff"
		out = append(out, f)
	}
	return out
}

func detectPodUnschedulableSignals(_ time.Time, ns string, s dashboardSnapshotSet) []ClusterDashboardSignal {
	if !s.podsOK {
		return nil
	}
	var out []ClusterDashboardSignal
	for _, p := range s.pods.Items {
		if !strings.EqualFold(p.HealthReason, "Unschedulable") {
			continue
		}
		severity := "medium"
		score := 74
		if p.AgeSec >= int64((30 * time.Minute).Seconds()) {
			severity = "high"
			score = 87
		}
		f := dashboardSignalItem("pod_unschedulable", "Pod", ns, p.Name, severity, score, "Pod is unschedulable.", "high", "pods")
		f.ActualData = fmt.Sprintf("phase %s, reason %s", valueOrUnknown(p.Phase), p.HealthReason)
		if p.AgeSec > 0 {
			f.CalculatedData = fmt.Sprintf("pod has been pending/not scheduled for %s", humanizeSignalDuration(time.Duration(p.AgeSec)*time.Second))
		} else {
			f.CalculatedData = "PodScheduled condition is False with reason Unschedulable"
		}
		out = append(out, f)
	}
	return out
}

func detectDeploymentUnavailableSignals(_ time.Time, ns string, s dashboardSnapshotSet) []ClusterDashboardSignal {
	if !s.depsOK {
		return nil
	}
	var out []ClusterDashboardSignal
	for _, d := range s.deps.Items {
		desired, ready := parseReadyPair(d.Ready)
		if desired <= 0 || ready > 0 || d.Available > 0 {
			continue
		}
		minAge := signalDeploymentUnavailableDuration
		if minAge <= 0 {
			minAge = 10 * time.Minute
		}
		if d.AgeSec > 0 && d.AgeSec < int64(minAge.Seconds()) {
			continue
		}
		severity := "medium"
		score := 73
		if strings.EqualFold(d.HealthBucket, deployBucketDegraded) || d.RolloutNeedsAttention {
			severity = "high"
			score = 88
		}
		f := dashboardSignalItem("deployment_unavailable", "Deployment", ns, d.Name, severity, score, "Deployment has desired replicas but no available pods.", "medium", "deployments")
		f.ActualData = fmt.Sprintf("ready %s, available %d, status %s", valueOrUnknown(d.Ready), d.Available, valueOrUnknown(d.Status))
		f.CalculatedData = fmt.Sprintf("no ready/available replicas for at least %s", humanizeSignalDuration(minAge))
		out = append(out, f)
	}
	return out
}

func podHasWaitingReason(reasons []string, want string) bool {
	for _, reason := range reasons {
		if strings.EqualFold(reason, want) {
			return true
		}
	}
	return false
}

func podWaitingReasonsMatching(reasons []string, match func(string) bool) []string {
	var out []string
	seen := map[string]struct{}{}
	for _, reason := range reasons {
		if !match(reason) {
			continue
		}
		key := strings.ToLower(reason)
		if _, ok := seen[key]; ok {
			continue
		}
		seen[key] = struct{}{}
		out = append(out, reason)
	}
	sort.Strings(out)
	return out
}

func isImagePullFailureReason(reason string) bool {
	switch strings.ToLower(strings.TrimSpace(reason)) {
	case "imagepullbackoff", "errimagepull", "invalidimagename", "registryunavailable":
		return true
	default:
		return false
	}
}

func parseReadyPair(value string) (desired, ready int) {
	parts := strings.Split(strings.TrimSpace(value), "/")
	if len(parts) != 2 {
		return 0, 0
	}
	_, _ = fmt.Sscanf(parts[0], "%d", &ready)
	_, _ = fmt.Sscanf(parts[1], "%d", &desired)
	return desired, ready
}

func detectAbnormalJobSignals(_ time.Time, ns string, s dashboardSnapshotSet) []ClusterDashboardSignal {
	if !s.jobsOK {
		return nil
	}
	var out []ClusterDashboardSignal
	for _, j := range EnrichJobListItemsForAPI(s.jobs.Items) {
		if j.NeedsAttention {
			f := dashboardSignalItem("abnormal_job", "Job", ns, j.Name, "high", 90, "Job has failed.", "high", "jobs")
			f.ActualData = fmt.Sprintf("status %s, active %d, succeeded %d, failed %d", j.Status, j.Active, j.Succeeded, j.Failed)
			f.CalculatedData = "failed terminal status observed"
			out = append(out, f)
		}
	}
	return out
}

func detectLongRunningJobSignals(_ time.Time, ns string, s dashboardSnapshotSet) []ClusterDashboardSignal {
	if !s.jobsOK {
		return nil
	}
	duration := s.longRunningJobDuration
	if duration <= 0 {
		duration = signalLongRunningJobDuration
	}
	var out []ClusterDashboardSignal
	for _, j := range EnrichJobListItemsForAPI(s.jobs.Items) {
		if !j.NeedsAttention && j.Status == "Running" && j.AgeSec >= int64(duration.Seconds()) {
			f := dashboardSignalItem("long_running_job", "Job", ns, j.Name, "medium", 62, fmt.Sprintf("Job has been running for more than %s.", humanizeSignalDuration(duration)), "medium", "jobs")
			f.ActualData = fmt.Sprintf("status %s, age %s, active %d", j.Status, humanizeSignalDuration(time.Duration(j.AgeSec)*time.Second), j.Active)
			f.CalculatedData = fmt.Sprintf("configured long-running threshold is %s", humanizeSignalDuration(duration))
			out = append(out, f)
		}
	}
	return out
}

func detectAbnormalCronJobSignals(_ time.Time, ns string, s dashboardSnapshotSet) []ClusterDashboardSignal {
	if !s.cjsOK {
		return nil
	}
	var out []ClusterDashboardSignal
	for _, cj := range EnrichCronJobListItemsForAPI(s.cjs.Items) {
		if cj.Active >= 8 {
			f := dashboardSignalItem("abnormal_cronjob", "CronJob", ns, cj.Name, "high", 88, "CronJob has an unusually large number of active jobs.", "high", "cronjobs")
			f.ActualData = fmt.Sprintf("active jobs %d, schedule %s", cj.Active, cj.Schedule)
			f.CalculatedData = "active job count is above the normal list-health range"
			out = append(out, f)
		}
	}
	return out
}

func detectCronJobNoRecentSuccessSignals(_ time.Time, ns string, s dashboardSnapshotSet) []ClusterDashboardSignal {
	if !s.cjsOK {
		return nil
	}
	duration := s.cronJobNoSuccessAge
	if duration <= 0 {
		duration = signalCronJobNoSuccessDuration
	}
	var out []ClusterDashboardSignal
	for _, cj := range EnrichCronJobListItemsForAPI(s.cjs.Items) {
		if !cj.Suspend && cj.AgeSec >= int64(duration.Seconds()) && cj.LastSuccessfulTime == 0 {
			f := dashboardSignalItem("cronjob_no_recent_success", "CronJob", ns, cj.Name, "medium", 60, fmt.Sprintf("CronJob has no successful run recorded after more than %s.", humanizeSignalDuration(duration)), "medium", "cronjobs")
			f.ActualData = fmt.Sprintf("last successful run missing, age %s, schedule %s", humanizeSignalDuration(time.Duration(cj.AgeSec)*time.Second), cj.Schedule)
			f.CalculatedData = fmt.Sprintf("successful run absent past %s threshold", humanizeSignalDuration(duration))
			out = append(out, f)
		}
	}
	return out
}

const (
	hpaAttentionSeverity = "medium"
	hpaAttentionScore    = 65
)

func detectHPANeedsAttentionSignals(_ time.Time, ns string, s dashboardSnapshotSet) []ClusterDashboardSignal {
	if !s.hpasOK {
		return nil
	}
	var out []ClusterDashboardSignal
	for _, item := range s.hpas.Items {
		hpa := horizontalpodautoscalers.WithScalingHealth(item)
		if !hpa.NeedsAttention {
			continue
		}
		reason := strings.Join(hpa.AttentionReasons, "; ")
		f := dashboardSignalItem("hpa_needs_attention", "HorizontalPodAutoscaler", ns, hpa.Name, hpaAttentionSeverity, hpaAttentionScore, reason, "high", "horizontalpodautoscalers")
		f.ActualData = reason
		if hpa.MaxReplicas > 0 {
			f.CalculatedData = fmt.Sprintf("current %d, desired %d, min %d, max %d", hpa.CurrentReplicas, hpa.DesiredReplicas, hpa.MinReplicas, hpa.MaxReplicas)
		}
		out = append(out, f)
	}
	return out
}

func detectStaleTransitionalHelmReleaseSignals(now time.Time, ns string, s dashboardSnapshotSet) []ClusterDashboardSignal {
	if !s.helmOK {
		return nil
	}
	duration := s.staleHelmReleaseAge
	if duration <= 0 {
		duration = signalStaleHelmReleaseDuration
	}
	var out []ClusterDashboardSignal
	for _, rel := range s.helmReleases.Items {
		if !isTransitionalHelmStatus(rel.Status) {
			continue
		}
		age := "last update time is unknown"
		stale := rel.Updated == 0
		if rel.Updated > 0 {
			d := now.Sub(time.Unix(rel.Updated, 0))
			stale = d >= duration
			age = fmt.Sprintf("status has been transitional for more than %s", humanizeSignalDuration(duration))
		}
		if stale {
			f := dashboardSignalItem("stale_transitional_helm_release", "HelmRelease", ns, rel.Name, "high", 86, age, "medium", "helm")
			f.ActualData = fmt.Sprintf("status %s, revision %d", rel.Status, rel.Revision)
			f.CalculatedData = fmt.Sprintf("stale threshold %s", humanizeSignalDuration(duration))
			out = append(out, f)
		}
	}
	return out
}

func detectServiceNoReadyEndpointsSignals(now time.Time, ns string, s dashboardSnapshotSet) []ClusterDashboardSignal {
	return dashboardSignalsOfType(detectServiceConnectivitySignals(now, ns, s), "service_no_ready_endpoints")
}

func detectServiceConnectivitySignals(_ time.Time, ns string, s dashboardSnapshotSet) []ClusterDashboardSignal {
	if !s.svcsOK || s.svcs.Meta.Coverage != CoverageClassFull || s.svcs.Meta.Completeness != CompletenessClassComplete {
		return nil
	}
	podIndex := buildPodLabelIndex(s.pods, s.podsOK)
	selectorMatches := make(serviceSelectorMatchMemo)
	var out []ClusterDashboardSignal
	for _, svc := range s.svcs.Items {
		reason := serviceEndpointIssue(svc)
		if reason == "" {
			continue
		}
		f := dashboardSignalItem("service_no_ready_endpoints", "Service", ns, svc.Name, "medium", 66, reason, "high", "services")
		f.ActualData = fmt.Sprintf("ready %d, not ready %d endpoint addresses", svc.EndpointsReady, svc.EndpointsNotReady)
		if svc.EndpointsNotReady == 0 {
			e := serviceSelectorEvidenceFor(svc, podIndex, selectorMatches)
			if e.Coverage == "complete" {
				if e.MatchingPods == 0 {
					f = dashboardSignalItem("service_no_matching_cached_pods", "Service", ns, svc.Name, "medium", 68, reason+" The selector matches no observed Pods.", "high", "services")
				}
				f.ActualData = fmt.Sprintf("selector %s · %d matching cached Pods · 0 endpoint addresses", e.Selector, e.MatchingPods)
			}
		}
		f.CalculatedData = "Complete EndpointSlice observation"
		out = append(out, f)
	}
	return out
}

func serviceEndpointIssue(svc dto.ServiceListItemDTO) string {
	if svc.Type == "ExternalName" || svc.EndpointCoverage != "complete" || svc.EndpointsReady != 0 || svc.EndpointsNotReady < 0 {
		return ""
	}
	if svc.EndpointsNotReady == 0 {
		return "Service has no observed endpoint addresses."
	}
	return "Service has observed endpoint addresses, but none are ready."
}

func dashboardSignalsOfType(signals []ClusterDashboardSignal, signalType string) []ClusterDashboardSignal {
	out := make([]ClusterDashboardSignal, 0, len(signals))
	for _, signal := range signals {
		if signal.SignalType == signalType {
			out = append(out, signal)
		}
	}
	return out
}

type serviceSelectorEvidence struct {
	Coverage     string
	Selector     string
	MatchingPods int
}

type serviceSelectorMatchMemo map[string]int

type podLabelIndex struct {
	coverage string
	labels   []labels.Set
	postings map[string][]int
}

func buildPodLabelIndex(pods PodsSnapshot, podsOK bool) podLabelIndex {
	index := podLabelIndex{coverage: "unknown"}
	if !podsOK || pods.Meta.Coverage != CoverageClassFull || pods.Meta.Completeness != CompletenessClassComplete {
		return index
	}
	index.labels = make([]labels.Set, 0, len(pods.Items))
	index.postings = make(map[string][]int)
	for _, pod := range pods.Items {
		if !pod.LabelsObserved {
			return podLabelIndex{coverage: "unknown"}
		}
		podLabels := labels.Set(pod.Labels)
		podIndex := len(index.labels)
		index.labels = append(index.labels, podLabels)
		for key, value := range podLabels {
			postingKey := key + "\x00" + value
			index.postings[postingKey] = append(index.postings[postingKey], podIndex)
		}
	}
	index.coverage = "complete"
	return index
}

func canonicalServiceSelectorKey(selector map[string]string) string {
	keys := make([]string, 0, len(selector))
	for key := range selector {
		keys = append(keys, key)
	}
	sort.Strings(keys)

	encoded := make([]byte, 0, 1+len(keys)*2)
	encoded = append(encoded, 1) // Canonical selector key format version.
	encoded = binary.AppendUvarint(encoded, uint64(len(keys)))
	for _, key := range keys {
		value := selector[key]
		encoded = binary.AppendUvarint(encoded, uint64(len(key)))
		encoded = append(encoded, key...)
		encoded = binary.AppendUvarint(encoded, uint64(len(value)))
		encoded = append(encoded, value...)
	}
	return string(encoded)
}

func serviceSelectorEvidenceFor(svc dto.ServiceListItemDTO, podIndex podLabelIndex, memo serviceSelectorMatchMemo) serviceSelectorEvidence {
	if svc.Type == "ExternalName" || len(svc.Selector) == 0 {
		return serviceSelectorEvidence{Coverage: "not_applicable"}
	}
	evidence := serviceSelectorEvidence{
		Coverage: "unknown",
		Selector: labels.SelectorFromSet(svc.Selector).String(),
	}
	if podIndex.coverage != "complete" {
		return evidence
	}
	selectorKey := canonicalServiceSelectorKey(svc.Selector)
	if matchingPods, ok := memo[selectorKey]; ok {
		evidence.Coverage = "complete"
		evidence.MatchingPods = matchingPods
		return evidence
	}
	selector := labels.SelectorFromSet(svc.Selector)
	var candidates []int
	for key, value := range svc.Selector {
		posting := podIndex.postings[key+"\x00"+value]
		if len(posting) == 0 {
			evidence.Coverage = "complete"
			memo[selectorKey] = 0
			return evidence
		}
		if candidates == nil || len(posting) < len(candidates) {
			candidates = posting
		}
	}
	for _, candidate := range candidates {
		if selector.Matches(podIndex.labels[candidate]) {
			evidence.MatchingPods++
		}
	}
	evidence.Coverage = "complete"
	memo[selectorKey] = evidence.MatchingPods
	return evidence
}

func detectServiceNoMatchingCachedPodsSignals(now time.Time, ns string, s dashboardSnapshotSet) []ClusterDashboardSignal {
	return dashboardSignalsOfType(detectServiceConnectivitySignals(now, ns, s), "service_no_matching_cached_pods")
}

func detectIngressPendingAddressSignals(_ time.Time, ns string, s dashboardSnapshotSet) []ClusterDashboardSignal {
	if !s.ingsOK {
		return nil
	}
	var out []ClusterDashboardSignal
	for _, ing := range EnrichIngressListItemsForAPI(s.ings.Items) {
		if ing.NeedsAttention && ing.AddressState == "pending" {
			f := dashboardSignalItem("ingress_pending_address", "Ingress", ns, ing.Name, "medium", 64, "Ingress has no assigned address yet.", "medium", "ingresses")
			f.ActualData = fmt.Sprintf("%d host%s, 0 addresses", len(ing.Hosts), pluralSuffix(len(ing.Hosts)))
			f.CalculatedData = fmt.Sprintf("address state %s, TLS %s", ing.AddressState, ing.TLSHint)
			out = append(out, f)
		}
	}
	return out
}

func detectIngressNeedsAttentionSignals(_ time.Time, ns string, s dashboardSnapshotSet) []ClusterDashboardSignal {
	if !s.ingsOK {
		return nil
	}
	var out []ClusterDashboardSignal
	for _, ing := range EnrichIngressListItemsForAPI(s.ings.Items) {
		if ing.NeedsAttention && ing.AddressState != "pending" {
			f := dashboardSignalItem("ingress_needs_attention", "Ingress", ns, ing.Name, "medium", 64, "Ingress routing needs attention.", "medium", "ingresses")
			f.ActualData = fmt.Sprintf("%d host%s, %d address%s", len(ing.Hosts), pluralSuffix(len(ing.Hosts)), len(ing.Addresses), pluralSuffix(len(ing.Addresses)))
			f.CalculatedData = fmt.Sprintf("routing health %s, TLS %s", ing.RoutingHealthBucket, ing.TLSHint)
			out = append(out, f)
		}
	}
	return out
}

func detectIngressBackendIntegritySignals(_ time.Time, ns string, s dashboardSnapshotSet) []ClusterDashboardSignal {
	if !s.ingsOK || !s.svcsOK || s.svcs.Meta.Coverage != CoverageClassFull || s.svcs.Meta.Completeness != CompletenessClassComplete {
		return nil
	}
	servicesByName := make(map[string]dto.ServiceListItemDTO, len(s.svcs.Items))
	for _, svc := range s.svcs.Items {
		servicesByName[svc.Name] = svc
	}

	var out []ClusterDashboardSignal
	seen := map[string]struct{}{}
	for _, ing := range s.ings.Items {
		if !ing.BackendsObserved {
			continue
		}
		impacts := map[string]*routeImpact{}
		for _, backend := range ing.Backends {
			if backend.ServiceName == "" {
				continue
			}
			service, found := servicesByName[backend.ServiceName]
			if !found {
				out = appendIngressBackendSignal(out, seen, ing, backend, "ingress_backend_service_missing", "high", 86, "Ingress backend Service is missing.", "backend Service not present in complete cached Service snapshot", ns)
				continue
			}
			if !service.PortsObserved {
				continue
			}
			if !serviceHasIngressBackendPort(service, backend.ServicePort) {
				out = appendIngressBackendSignal(out, seen, ing, backend, "ingress_backend_port_missing", "high", 84, "Ingress backend port is missing from its Service.", "backend port not present in cached Service ports", ns)
				continue
			}
			if reason := serviceEndpointIssue(service); reason != "" {
				group := impacts[backend.ServiceName]
				if group == nil {
					group = &routeImpact{}
					impacts[backend.ServiceName] = group
				}
				group.add(ing.Name, backend)
			}
		}
		for _, name := range slices.Sorted(maps.Keys(impacts)) {
			svc := servicesByName[name]
			f := dashboardSignalItem("ingress_backend_no_ready_endpoints", "Ingress", ns, ing.Name, "medium", 70, serviceEndpointIssue(svc), "high", "ingresses")
			f.ActualData = fmt.Sprintf("Service %s/%s: ready 0, not ready %d endpoint addresses", ns, name, svc.EndpointsNotReady)
			f.CalculatedData = "Complete EndpointSlice observation"
			f.backendService, f.routeImpact = name, impacts[name]
			f.HistoryKey = strings.Join([]string{f.SignalType, "namespace", ns, "Service", name}, "|")
			out = append(out, f)
		}
	}
	return out
}

func serviceHasIngressBackendPort(service dto.ServiceListItemDTO, backendPort string) bool {
	if backendPort == "" {
		return false
	}
	for _, port := range service.Ports {
		if port.Name == backendPort || fmt.Sprintf("%d", port.Port) == backendPort {
			return true
		}
	}
	return false
}

func appendIngressBackendSignal(out []ClusterDashboardSignal, seen map[string]struct{}, ing dto.IngressListItemDTO, backend dto.IngressBackendReferenceDTO, signalType, severity string, score int, reason, calculatedData, namespace string) []ClusterDashboardSignal {
	key := signalType + "\x00" + ing.Name + "\x00" + backend.ServiceName + "\x00" + backend.ServicePort
	if _, ok := seen[key]; ok {
		return out
	}
	seen[key] = struct{}{}
	route := "default backend"
	if !backend.Default {
		route = valueOrUnknown(backend.Host) + valueOrUnknown(backend.Path)
	}
	port := backend.ServicePort
	if port == "" {
		port = "<unspecified>"
	}
	f := dashboardSignalItem(signalType, "Ingress", namespace, ing.Name, severity, score, reason, "high", "ingresses")
	f.HistoryKey = strings.Join([]string{signalType, "namespace", namespace, "Ingress", ing.Name, backend.ServiceName, port}, "|")
	f.ActualData = fmt.Sprintf("route %s → Service %s/%s:%s", route, namespace, backend.ServiceName, port)
	f.CalculatedData = calculatedData
	return append(out, f)
}

func detectPVCNeedsAttentionSignals(_ time.Time, ns string, s dashboardSnapshotSet) []ClusterDashboardSignal {
	if !s.pvcsOK {
		return nil
	}
	var out []ClusterDashboardSignal
	for _, pvc := range EnrichPVCListItemsForAPI(s.pvcs.Items) {
		if !pvc.NeedsAttention {
			continue
		}
		severity := "medium"
		score := 63
		reason := "PersistentVolumeClaim is not bound or has a pending resize signal."
		if pvc.HealthBucket == deployBucketDegraded {
			severity = "high"
			score = 84
			reason = "PersistentVolumeClaim is in a degraded phase."
		}
		f := dashboardSignalItem("pvc_needs_attention", "PersistentVolumeClaim", ns, pvc.Name, severity, score, reason, "medium", "persistentvolumeclaims")
		f.ActualData = fmt.Sprintf("phase %s, requested %s, capacity %s", pvc.Phase, pvc.RequestedStorage, pvc.Capacity)
		if pvc.ResizePending {
			f.CalculatedData = "requested storage differs from current capacity"
		} else {
			f.CalculatedData = fmt.Sprintf("binding health %s", pvc.HealthBucket)
		}
		out = append(out, f)
	}
	return out
}

func detectPVCNodeBoundStorageSignals(_ time.Time, ns string, s dashboardSnapshotSet) []ClusterDashboardSignal {
	if !s.pvcsOK {
		return nil
	}
	pvsByName := map[string]dto.PersistentVolumeDTO{}
	if s.pvsOK {
		for _, pv := range s.pvs.Items {
			pvsByName[pv.Name] = pv
		}
	}
	var out []ClusterDashboardSignal
	for _, pvc := range s.pvcs.Items {
		pv, hasPV := pvsByName[pvc.VolumeName]
		evidence := nodeBoundStorageEvidence(pvc.StorageClassName, pv, hasPV)
		if !evidence.bound {
			continue
		}

		reason := "PersistentVolumeClaim is backed by storage tied to a specific node."
		f := dashboardSignalItem("pvc_node_bound_storage", "PersistentVolumeClaim", ns, pvc.Name, "medium", 64, reason, evidence.confidence, "persistentvolumeclaims")
		f.ActualData = fmt.Sprintf("storageClass %s, volume %s", valueOrUnknown(pvc.StorageClassName), valueOrUnknown(pvc.VolumeName))
		f.CalculatedData = evidence.summary()
		out = append(out, f)

		if hasPV && strings.TrimSpace(pv.Name) != "" {
			pvSignal := dashboardSignalItem("pv_node_bound_storage", "PersistentVolume", "", pv.Name, "medium", 62, "PersistentVolume is tied to a specific node.", evidence.confidence, "persistentvolumes")
			pvSignal.Scope = "cluster"
			pvSignal.ScopeLocation = ""
			pvSignal.Namespace = ""
			pvSignal.ActualData = fmt.Sprintf("claim %s/%s, storageClass %s", ns, pvc.Name, valueOrUnknown(pv.StorageClassName))
			pvSignal.CalculatedData = evidence.summary()
			out = append(out, pvSignal)
		}
	}
	return out
}

func detectClusterPVNodeBoundStorageSignals(pvs PersistentVolumesSnapshot) []ClusterDashboardSignal {
	var out []ClusterDashboardSignal
	for _, pv := range pvs.Items {
		evidence := nodeBoundStorageEvidence(pv.StorageClassName, pv, true)
		if !evidence.bound {
			continue
		}
		f := dashboardSignalItem("pv_node_bound_storage", "PersistentVolume", "", pv.Name, "medium", 62, "PersistentVolume is tied to a specific node.", evidence.confidence, "persistentvolumes")
		f.Scope = "cluster"
		f.ScopeLocation = ""
		f.Namespace = ""
		f.ActualData = fmt.Sprintf("claim %s, storageClass %s", valueOrUnknown(pv.ClaimRef), valueOrUnknown(pv.StorageClassName))
		f.CalculatedData = evidence.summary()
		out = append(out, f)
	}
	return out
}

type nodeBoundStorageSignalEvidence struct {
	bound        bool
	storageHint  string
	sourceHint   string
	nodeAffinity []string
	confidence   string
}

func (e nodeBoundStorageSignalEvidence) summary() string {
	parts := make([]string, 0, 3)
	if e.storageHint != "" {
		parts = append(parts, e.storageHint)
	}
	if e.sourceHint != "" {
		parts = append(parts, e.sourceHint)
	}
	if len(e.nodeAffinity) > 0 {
		nodes := append([]string(nil), e.nodeAffinity...)
		sort.Strings(nodes)
		parts = append(parts, "node affinity "+strings.Join(nodes, ", "))
	}
	if len(parts) == 0 {
		return "storage appears node-local"
	}
	return strings.Join(parts, "; ")
}

func nodeBoundStorageEvidence(storageClass string, pv dto.PersistentVolumeDTO, hasPV bool) nodeBoundStorageSignalEvidence {
	out := nodeBoundStorageSignalEvidence{confidence: "medium"}
	if isNodeLocalStorageClass(storageClass) {
		out.bound = true
		out.storageHint = fmt.Sprintf("storageClass %s is commonly node-local", storageClass)
	}
	if hasPV {
		if isNodeLocalVolumeSource(pv.VolumeSourceType) {
			out.bound = true
			out.sourceHint = fmt.Sprintf("PV source %s", pv.VolumeSourceType)
		}
		if len(pv.NodeAffinity) > 0 {
			out.bound = true
			out.nodeAffinity = append([]string(nil), pv.NodeAffinity...)
			out.confidence = "high"
		}
		if out.storageHint == "" && isNodeLocalStorageClass(pv.StorageClassName) {
			out.bound = true
			out.storageHint = fmt.Sprintf("storageClass %s is commonly node-local", pv.StorageClassName)
		}
	}
	return out
}

func isNodeLocalVolumeSource(sourceType string) bool {
	switch strings.ToLower(strings.TrimSpace(sourceType)) {
	case "local", "hostpath":
		return true
	default:
		return false
	}
}

func isNodeLocalStorageClass(name string) bool {
	normalized := strings.ToLower(strings.TrimSpace(name))
	normalized = strings.ReplaceAll(normalized, "_", "-")
	normalized = strings.ReplaceAll(normalized, ".", "-")
	switch normalized {
	case "local", "local-storage", "local-path", "hostpath", "host-path", "localpath", "microk8s-hostpath", "openebs-hostpath", "rancher-io-local-path":
		return true
	default:
		return strings.Contains(normalized, "local-path") || strings.Contains(normalized, "hostpath") || strings.Contains(normalized, "host-path")
	}
}

func valueOrUnknown(value string) string {
	value = strings.TrimSpace(value)
	if value == "" {
		return "unknown"
	}
	return value
}

func detectRolePermissionSurfaceSignals(_ time.Time, ns string, s dashboardSnapshotSet) []ClusterDashboardSignal {
	if !s.rolesOK {
		return nil
	}
	var out []ClusterDashboardSignal
	for _, role := range EnrichRoleListItemsForAPI(s.roles.Items) {
		if role.NeedsAttention {
			f := dashboardSignalItem("role_permission_surface", "Role", ns, role.Name, "low", 42, "Role has an empty or broad rule surface.", "medium", "roles")
			f.ActualData = fmt.Sprintf("%d rule%s", role.RulesCount, pluralSuffix(role.RulesCount))
			f.CalculatedData = fmt.Sprintf("permission breadth %s", role.PrivilegeBreadth)
			out = append(out, f)
		}
	}
	return out
}

func detectRoleBindingSubjectSurfaceSignals(_ time.Time, ns string, s dashboardSnapshotSet) []ClusterDashboardSignal {
	if !s.roleBindingsOK {
		return nil
	}
	var out []ClusterDashboardSignal
	for _, rb := range EnrichRoleBindingListItemsForAPI(s.roleBindings.Items) {
		if rb.NeedsAttention {
			f := dashboardSignalItem("rolebinding_subject_surface", "RoleBinding", ns, rb.Name, "low", 40, "RoleBinding has an empty or broad subject surface.", "medium", "rolebindings")
			f.ActualData = fmt.Sprintf("%d subject%s, %s reference", rb.SubjectsCount, pluralSuffix(rb.SubjectsCount), rb.BindingHint)
			f.CalculatedData = fmt.Sprintf("subject breadth %s", rb.SubjectBreadth)
			out = append(out, f)
		}
	}
	return out
}

func detectResourceQuotaPressureSignals(_ time.Time, ns string, s dashboardSnapshotSet) []ClusterDashboardSignal {
	if !s.quotasOK {
		return nil
	}
	warnRatio := s.quotaWarnRatio
	if warnRatio <= 0 {
		warnRatio = quotaWarnRatio
	}
	critRatio := s.quotaCritRatio
	if critRatio <= 0 {
		critRatio = quotaCritRatio
	}
	var out []ClusterDashboardSignal
	for _, quota := range s.resourceQuotas.Items {
		for _, entry := range quota.Entries {
			if entry.Ratio == nil || *entry.Ratio < warnRatio {
				continue
			}
			ratio := *entry.Ratio
			severity := "medium"
			score := 68
			if ratio >= critRatio {
				severity = "high"
				score = 92
			}
			f := dashboardSignalItem("resource_quota_pressure", "ResourceQuota", ns, quota.Name, severity, score, "Resource quota "+entry.Key+" is nearing its hard limit.", "high", "namespaces")
			f.HistoryKey = "resource_quota_pressure|" + ns + "|" + quota.Name + "|" + entry.Key
			f.ActualData = fmt.Sprintf("%s: %s / %s", entry.Key, entry.Used, entry.Hard)
			f.CalculatedData = fmt.Sprintf("%.0f%% of hard limit", ratio*100)
			out = append(out, f)
		}
	}
	return out
}

func detectEmptyConfigMapSignals(_ time.Time, ns string, s dashboardSnapshotSet) []ClusterDashboardSignal {
	if !s.cmsOK {
		return nil
	}
	var out []ClusterDashboardSignal
	for _, cm := range s.cms.Items {
		if cm.KeysCount == 0 {
			out = append(out, dashboardSignalItem("empty_configmap", "ConfigMap", ns, cm.Name, "low", 35, "ConfigMap has no data keys.", "high", "configmaps"))
		}
	}
	return out
}

func detectEmptySecretSignals(_ time.Time, ns string, s dashboardSnapshotSet) []ClusterDashboardSignal {
	if !s.secsOK {
		return nil
	}
	var out []ClusterDashboardSignal
	for _, sec := range s.secs.Items {
		if sec.KeysCount == 0 {
			out = append(out, dashboardSignalItem("empty_secret", "Secret", ns, sec.Name, "low", 35, "Secret has no data keys.", "high", "secrets"))
		}
	}
	return out
}

func detectPotentiallyUnusedPVCSignals(_ time.Time, ns string, s dashboardSnapshotSet) []ClusterDashboardSignal {
	if !s.pvcsOK || !s.podsOK || len(s.pods.Items) > 0 {
		return nil
	}
	minAge := s.unusedResourceAge
	if minAge <= 0 {
		minAge = signalUnusedResourceAgeDuration
	}
	var out []ClusterDashboardSignal
	for _, pvc := range EnrichPVCListItemsForAPI(s.pvcs.Items) {
		if !pvc.NeedsAttention && pvc.AgeSec >= int64(minAge.Seconds()) {
			f := dashboardSignalItem("potentially_unused_pvc", "PersistentVolumeClaim", ns, pvc.Name, "low", 30, "Potentially unused: no pods are present in the cached namespace snapshot.", "low", "persistentvolumeclaims")
			f.ActualData = fmt.Sprintf("0 pods in namespace snapshot, PVC age %s", humanizeSignalDuration(time.Duration(pvc.AgeSec)*time.Second))
			f.CalculatedData = fmt.Sprintf("unused-candidate age threshold %s", humanizeSignalDuration(minAge))
			out = append(out, f)
		}
	}
	return out
}

func detectPotentiallyUnusedServiceAccountSignals(_ time.Time, ns string, s dashboardSnapshotSet) []ClusterDashboardSignal {
	if !s.sasOK || !s.podsOK || len(s.pods.Items) > 0 {
		return nil
	}
	minAge := s.unusedResourceAge
	if minAge <= 0 {
		minAge = signalUnusedResourceAgeDuration
	}
	var out []ClusterDashboardSignal
	for _, sa := range s.sas.Items {
		if sa.Name != "default" && sa.AgeSec >= int64(minAge.Seconds()) {
			f := dashboardSignalItem("potentially_unused_serviceaccount", "ServiceAccount", ns, sa.Name, "low", 25, "Potentially unused: no pods are present in the cached namespace snapshot.", "low", "serviceaccounts")
			f.ActualData = fmt.Sprintf("0 pods in namespace snapshot, service account age %s", humanizeSignalDuration(time.Duration(sa.AgeSec)*time.Second))
			f.CalculatedData = fmt.Sprintf("unused-candidate age threshold %s", humanizeSignalDuration(minAge))
			out = append(out, f)
		}
	}
	return out
}

func humanizeSignalDuration(d time.Duration) string {
	if d <= 0 {
		return "0 minutes"
	}
	if d%(24*time.Hour) == 0 {
		days := int(d / (24 * time.Hour))
		if days == 1 {
			return "24 hours"
		}
		return fmt.Sprintf("%d days", days)
	}
	if d%time.Hour == 0 {
		hours := int(d / time.Hour)
		if hours == 1 {
			return "1 hour"
		}
		return fmt.Sprintf("%d hours", hours)
	}
	if d%time.Minute == 0 {
		minutes := int(d / time.Minute)
		if minutes == 1 {
			return "1 minute"
		}
		return fmt.Sprintf("%d minutes", minutes)
	}
	return d.Round(time.Second).String()
}

// detectContainerNearLimitSignals flags pods whose aggregated usage is close to
// their aggregated CPU or memory limit. Uses pod-level CPU/MemoryLimit totals
// populated by the pod list resource layer; pods with no limits set or no
// matching metrics sample are skipped. The threshold comes from
// policy.Signals.Detectors.ContainerNearLimit.Percent (default 90%), stored on the set.
func detectContainerNearLimitSignals(_ time.Time, ns string, s dashboardSnapshotSet) []ClusterDashboardSignal {
	if !s.podsOK || !s.podMetricsOK {
		return nil
	}
	threshold := s.containerNearLimitPct
	if threshold <= 0 {
		return nil
	}
	metricsByKey := make(map[string]dto.PodMetricsDTO, len(s.podMetrics.Items))
	for _, pm := range s.podMetrics.Items {
		metricsByKey[pm.Namespace+"/"+pm.Name] = pm
	}
	if len(metricsByKey) == 0 {
		return nil
	}
	var out []ClusterDashboardSignal
	for _, pod := range s.pods.Items {
		if pod.CPULimitMilli <= 0 && pod.MemoryLimitBytes <= 0 {
			continue
		}
		pm, ok := metricsByKey[pod.Namespace+"/"+pod.Name]
		if !ok {
			continue
		}
		var usageCPU, usageMem int64
		for _, cm := range pm.Containers {
			usageCPU += cm.CPUMilli
			usageMem += cm.MemoryBytes
		}
		cpuPct := percentOfMilli(usageCPU, pod.CPULimitMilli)
		memPct := percentOfBytes(usageMem, pod.MemoryLimitBytes)
		if cpuPct < float64(threshold) && memPct < float64(threshold) {
			continue
		}
		reason := containerNearLimitReason(cpuPct, memPct, threshold)
		severity := "medium"
		score := 70
		if cpuPct >= 100 || memPct >= 100 {
			severity = "high"
			score = 85
		}
		f := dashboardSignalItem("container_near_limit", "Pod", ns, pod.Name, severity, score, reason, "high", "pods")
		f.ActualData = fmt.Sprintf("cpu %.0f%%, memory %.0f%% of limit", cpuPct, memPct)
		f.CalculatedData = fmt.Sprintf("threshold %d%%", threshold)
		out = append(out, f)
	}
	return out
}

// detectNodeResourcePressureSignals flags nodes whose CPU or memory usage is
// at or above the configured percentage of allocatable capacity. Runs once at
// cluster scope (not per namespace). Uses the cached cluster-scope node
// metrics snapshot and nodes snapshot so it never triggers a live fetch.
func detectNodeResourcePressureSignals(_ time.Time, plane *clusterPlane, nodesSnap NodesSnapshot, thresholdPct int) []ClusterDashboardSignal {
	if plane == nil || thresholdPct <= 0 || len(nodesSnap.Items) == 0 {
		return nil
	}
	nodeMetricsSnap, ok := peekClusterSnapshot(&plane.nodeMetricsStore)
	if !ok || nodeMetricsSnap.Err != nil || len(nodeMetricsSnap.Items) == 0 {
		return nil
	}
	return detectNodeResourcePressureFromSnapshots(nodesSnap, nodeMetricsSnap, thresholdPct)
}

// Pure shared detector; history supplies independently validated cache evidence.
func detectNodeResourcePressureFromSnapshots(nodesSnap NodesSnapshot, nodeMetricsSnap NodeMetricsSnapshot, thresholdPct int) []ClusterDashboardSignal {
	byName := make(map[string]dto.NodeMetricsDTO, len(nodeMetricsSnap.Items))
	for _, nm := range nodeMetricsSnap.Items {
		byName[nm.Name] = nm
	}
	var out []ClusterDashboardSignal
	for _, n := range nodesSnap.Items {
		nm, ok := byName[n.Name]
		if !ok {
			continue
		}
		cpuAlloc := parseCPUMilli(n.CPUAllocatable)
		memAlloc := parseMemoryBytes(n.MemoryAllocatable)
		cpuPct := percentOfMilli(nm.CPUMilli, cpuAlloc)
		memPct := percentOfBytes(nm.MemoryBytes, memAlloc)
		if cpuPct < float64(thresholdPct) && memPct < float64(thresholdPct) {
			continue
		}
		reason := nodeResourcePressureReason(cpuPct, memPct, thresholdPct)
		severity := "medium"
		score := 72
		if cpuPct >= 95 || memPct >= 95 {
			severity = "high"
			score = 90
		}
		f := dashboardSignalItem("node_resource_pressure", "Node", "", n.Name, severity, score, reason, "high", "nodes")
		f.Scope = "cluster"
		f.ScopeLocation = ""
		f.ActualData = fmt.Sprintf("cpu %.0f%%, memory %.0f%% of allocatable", cpuPct, memPct)
		f.CalculatedData = fmt.Sprintf("threshold %d%%", thresholdPct)
		out = append(out, f)
	}
	return out
}

func nodeResourcePressureReason(cpuPct, memPct float64, threshold int) string {
	cpuHit := cpuPct >= float64(threshold)
	memHit := memPct >= float64(threshold)
	switch {
	case cpuHit && memHit:
		return "Node CPU and memory usage are near or above allocatable capacity."
	case cpuHit:
		return "Node CPU usage is near or above allocatable capacity."
	default:
		return "Node memory usage is near or above allocatable capacity."
	}
}

func containerNearLimitReason(cpuPct, memPct float64, threshold int) string {
	cpuHit := cpuPct >= float64(threshold)
	memHit := memPct >= float64(threshold)
	switch {
	case cpuHit && memHit:
		return "Pod CPU and memory usage are near or above configured limits."
	case cpuHit:
		return "Pod CPU usage is near or above configured limit."
	default:
		return "Pod memory usage is near or above configured limit."
	}
}
