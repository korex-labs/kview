package dataplane

import (
	"encoding/json"
	"fmt"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/korex-labs/kview/v5/internal/kube/dto"
)

func TestSplitDashboardSummariesOmitOtherTabPayload(t *testing.T) {
	signalsJSON, err := json.Marshal(ClusterDashboardSignalsSummary{})
	if err != nil {
		t.Fatal(err)
	}
	for _, field := range []string{"\"plane\"", "\"resources\"", "\"dataplane\"", "\"usage\""} {
		if strings.Contains(string(signalsJSON), field) {
			t.Fatalf("signals response contains %s: %s", field, signalsJSON)
		}
	}

	dataplaneJSON, err := json.Marshal(ClusterDashboardDataplaneSummary{})
	if err != nil {
		t.Fatal(err)
	}
	for _, field := range []string{"\"signals\"", "\"derived\""} {
		if strings.Contains(string(dataplaneJSON), field) {
			t.Fatalf("dataplane response contains %s: %s", field, dataplaneJSON)
		}
	}
}

func TestResourceTotalsCompletenessLabel(t *testing.T) {
	tests := []struct {
		visible, cached int
		want            string
	}{
		{0, 0, "unknown"},
		{5, 0, "unknown"},
		{5, 2, "partial"},
		{3, 3, "complete"},
		{10, 11, "complete"},
	}
	for _, tc := range tests {
		if g := resourceTotalsCompletenessLabel(tc.visible, tc.cached); g != tc.want {
			t.Fatalf("visible=%d cached=%d: got %q want %q", tc.visible, tc.cached, g, tc.want)
		}
	}
}

func TestVisibleNamespacesWithCachedDataplaneLists(t *testing.T) {
	p := newClusterPlane("c", ProfileFocused, DiscoveryModeTargeted, ObservationScope{}, nil, nil, nil)
	now := time.Now().UTC()
	meta := SnapshotMetadata{ObservedAt: now}
	setNamespacedSnapshot(&p.helmReleasesStore, "bravo", HelmReleasesSnapshot{Items: []dto.HelmReleaseDTO{{Name: "rel1"}}, Meta: meta})

	vis := []string{"alpha", "bravo", "charlie"}
	got := visibleNamespacesWithCachedDataplaneLists(p, vis)
	if len(got) != 1 || got[0] != "bravo" {
		t.Fatalf("got %#v", got)
	}
}

func TestDashboardSignalItemIncludesFocusedListHint(t *testing.T) {
	job := dashboardSignalItem("abnormal_job", "Job", "team-a", "migrate", "high", 90, "Job failed.", "high", "jobs")
	if job.Focus == nil {
		t.Fatal("expected namespaced signal focus hint")
	}
	if job.Focus.Resource != "jobs" || job.Focus.Namespace != "team-a" || job.Focus.Filter != "migrate" || job.Focus.Label != "migrate" {
		t.Fatalf("job focus hint = %+v", job.Focus)
	}

	ns := dashboardSignalItem("empty_namespace", "Namespace", "empty", "", "medium", 70, "Namespace is empty.", "medium", "namespaces")
	if ns.Focus == nil {
		t.Fatal("expected namespace signal focus hint")
	}
	if ns.Focus.Resource != "namespaces" || ns.Focus.Namespace != "" || ns.Focus.Filter != "empty" || ns.Focus.Label != "empty" {
		t.Fatalf("namespace focus hint = %+v", ns.Focus)
	}
}

func TestAggregateClusterDashboard_FromCachedPodsOnly(t *testing.T) {
	dm := NewManager(ManagerConfig{})
	mm := dm.(*manager)
	planeAny, _ := mm.PlaneForCluster(t.Context(), "ctx1")
	plane := planeAny.(*clusterPlane)

	now := time.Now().UTC()
	meta := SnapshotMetadata{ObservedAt: now}
	ns := "app"
	setClusterSnapshot(&plane.nsStore, NamespaceSnapshot{Meta: plane.snapshotMetaHot(time.Now().UTC()), Items: []dto.NamespaceListItemDTO{{Name: ns}}})
	setNamespacedSnapshot(&plane.podsStore, ns, PodsSnapshot{
		Meta: meta,
		Items: []dto.PodListItemDTO{
			{Name: "pod-a", Namespace: ns, Restarts: 5, Phase: "Running", Ready: "1/1"},
		},
	})
	setNamespacedSnapshot(&plane.depsStore, ns, DeploymentsSnapshot{Meta: meta, Items: nil})
	setNamespacedSnapshot(&plane.dsStore, ns, DaemonSetsSnapshot{Meta: meta, Items: []dto.DaemonSetDTO{{Name: "ds", Namespace: ns}}})
	setNamespacedSnapshot(&plane.stsStore, ns, StatefulSetsSnapshot{Meta: meta, Items: []dto.StatefulSetDTO{{Name: "sts", Namespace: ns}}})
	setNamespacedSnapshot(&plane.rsStore, ns, ReplicaSetsSnapshot{Meta: meta, Items: []dto.ReplicaSetDTO{{Name: "rs", Namespace: ns}}})
	setNamespacedSnapshot(&plane.jobsStore, ns, JobsSnapshot{Meta: meta, Items: []dto.JobDTO{{Name: "job", Namespace: ns}}})
	setNamespacedSnapshot(&plane.cjStore, ns, CronJobsSnapshot{Meta: meta, Items: []dto.CronJobDTO{{Name: "cj", Namespace: ns}}})
	setNamespacedSnapshot(&plane.svcsStore, ns, ServicesSnapshot{Meta: meta, Items: nil})
	setNamespacedSnapshot(&plane.ingStore, ns, IngressesSnapshot{Meta: meta, Items: nil})
	setNamespacedSnapshot(&plane.pvcsStore, ns, PVCsSnapshot{Meta: meta, Items: nil})
	setNamespacedSnapshot(&plane.cmsStore, ns, ConfigMapsSnapshot{Meta: meta, Items: []dto.ConfigMapDTO{{Name: "cm", Namespace: ns}}})
	setNamespacedSnapshot(&plane.secsStore, ns, SecretsSnapshot{Meta: meta, Items: []dto.SecretDTO{{Name: "sec", Namespace: ns}}})
	setNamespacedSnapshot(&plane.saStore, ns, ServiceAccountsSnapshot{Meta: meta, Items: []dto.ServiceAccountListItemDTO{{Name: "sa", Namespace: ns}}})
	setNamespacedSnapshot(&plane.rolesStore, ns, RolesSnapshot{Meta: meta, Items: []dto.RoleListItemDTO{{Name: "role", Namespace: ns}}})
	setNamespacedSnapshot(&plane.roleBindingsStore, ns, RoleBindingsSnapshot{Meta: meta, Items: []dto.RoleBindingListItemDTO{{Name: "rb", Namespace: ns}}})
	setNamespacedSnapshot(&plane.helmReleasesStore, ns, HelmReleasesSnapshot{Meta: meta, Items: []dto.HelmReleaseDTO{{Name: "rel", Namespace: ns}}})
	setNamespacedSnapshot(&plane.customResourcesStore, ns, CustomResourcesSnapshot{Meta: meta, Items: []dto.CustomResourceInstanceDTO{{Name: "cr", Namespace: ns, Kind: "Widget"}}})
	ratio := 0.93
	setNamespacedSnapshot(&plane.rqStore, ns, ResourceQuotasSnapshot{Meta: meta, Items: []dto.ResourceQuotaDTO{{
		Name:      "rq",
		Namespace: ns,
		Entries:   []dto.ResourceQuotaEntryDTO{{Key: "pods", Used: "9", Hard: "10", Ratio: &ratio}},
	}}})
	setNamespacedSnapshot(&plane.lrStore, ns, LimitRangesSnapshot{Meta: meta, Items: []dto.LimitRangeDTO{{Name: "limits", Namespace: ns}}})

	res, signalPanel, derived, cov := mm.aggregateClusterDashboard(plane, NamespaceSnapshot{}, []string{ns}, 1, NodesSnapshot{}, "denied", ClusterDashboardListOptions{})
	if res.Pods != 1 {
		t.Fatalf("pods: %d", res.Pods)
	}
	if res.DaemonSets != 1 || res.StatefulSets != 1 || res.ReplicaSets != 1 || res.Jobs != 1 || res.CronJobs != 1 {
		t.Fatalf("workload totals: %+v", res)
	}
	if res.ConfigMaps != 1 || res.Secrets != 1 || res.ServiceAccounts != 1 || res.Roles != 1 || res.RoleBindings != 1 || res.HelmReleases != 1 || res.CustomResources != 1 {
		t.Fatalf("config/access totals: %+v", res)
	}
	if res.ResourceQuotas != 1 || res.LimitRanges != 1 {
		t.Fatalf("quota/limit totals: %+v", res)
	}
	if signalPanel.EmptyConfigMaps != 1 || signalPanel.EmptySecrets != 1 {
		t.Fatalf("signals %+v", signalPanel)
	}
	if signalPanel.QuotaWarnings != 1 || signalPanel.High == 0 {
		t.Fatalf("quota signals %+v", signalPanel)
	}
	if cov.ResourceTotalsCompleteness != "complete" || cov.NamespacesInResourceTotals != 1 {
		t.Fatalf("cov %+v", cov)
	}
	if cov.VisibleNamespaces != 1 {
		t.Fatalf("visible %d", cov.VisibleNamespaces)
	}
	if derived.Nodes.Total != 1 || len(derived.Nodes.Nodes) != 1 || derived.Nodes.Nodes[0].Name == "" {
		t.Fatalf("derived nodes %+v", derived.Nodes)
	}
	if derived.HelmCharts.Total != 1 || len(derived.HelmCharts.Charts) != 1 {
		t.Fatalf("derived helm charts %+v", derived.HelmCharts)
	}

	_, noSignals, noDerivedSignals, _ := mm.aggregateClusterDashboardParts(plane, NamespaceSnapshot{}, []string{ns}, 1, NodesSnapshot{}, "denied", ClusterDashboardListOptions{}, true, false)
	if noSignals.Total != 0 || len(noSignals.Items) != 0 {
		t.Fatalf("dataplane-only aggregation returned signals: %+v", noSignals)
	}
	if len(noDerivedSignals.Nodes.Nodes) != 0 || len(noDerivedSignals.HelmCharts.Charts) != 0 {
		t.Fatalf("dataplane-only aggregation built signal projections: %+v", noDerivedSignals)
	}

	noResources, signalsOnly, derivedOnly, _ := mm.aggregateClusterDashboardParts(plane, NamespaceSnapshot{}, []string{ns}, 1, NodesSnapshot{}, "denied", ClusterDashboardListOptions{}, false, true)
	if noResources.Pods != 0 || noResources.HelmReleases != 0 {
		t.Fatalf("signals-only aggregation counted resources: %+v", noResources)
	}
	if signalsOnly.Total == 0 || len(derivedOnly.HelmCharts.Charts) != 1 {
		t.Fatalf("signals-only aggregation omitted signal projections: signals=%+v derived=%+v", signalsOnly, derivedOnly)
	}
}

func TestAggregateClusterDashboard_NoCacheUnknownTotals(t *testing.T) {
	dm := NewManager(ManagerConfig{})
	mm := dm.(*manager)
	planeAny, _ := mm.PlaneForCluster(t.Context(), "ctx2")
	plane := planeAny.(*clusterPlane)

	res, _, _, cov := mm.aggregateClusterDashboard(plane, NamespaceSnapshot{}, []string{"x", "y"}, 2, NodesSnapshot{}, "empty", ClusterDashboardListOptions{})
	if res.Pods != 0 || cov.ResourceTotalsCompleteness != "unknown" || cov.NamespacesInResourceTotals != 0 {
		t.Fatalf("res=%+v cov=%+v", res, cov)
	}
}

func TestAggregateClusterDashboard_ReportsPersistenceHydration(t *testing.T) {
	dm := NewManager(ManagerConfig{})
	mm := dm.(*manager)
	planeAny, _ := mm.PlaneForCluster(t.Context(), "ctx-hydrating")
	plane := planeAny.(*clusterPlane)
	plane.persistHydrating.Store(true)
	defer plane.persistHydrating.Store(false)

	_, _, _, cov := mm.aggregateClusterDashboard(plane, NamespaceSnapshot{}, []string{"app"}, 1, NodesSnapshot{}, "empty", ClusterDashboardListOptions{})
	if !cov.PersistenceHydrating {
		t.Fatalf("expected persistence hydration coverage flag, got %+v", cov)
	}
}

func TestAggregateClusterDashboard_PodRestartsAreSignals(t *testing.T) {
	dm := NewManager(ManagerConfig{})
	mm := dm.(*manager)
	planeAny, _ := mm.PlaneForCluster(t.Context(), "ctx3")
	plane := planeAny.(*clusterPlane)

	ns := "app"
	setClusterSnapshot(&plane.nsStore, NamespaceSnapshot{Meta: plane.snapshotMetaHot(time.Now().UTC()), Items: []dto.NamespaceListItemDTO{{Name: ns}}})
	setNamespacedSnapshot(&plane.podsStore, ns, PodsSnapshot{
		Meta: SnapshotMetadata{ObservedAt: time.Now().UTC()},
		Items: []dto.PodListItemDTO{
			{Name: "pod-a", Namespace: ns, Restarts: 10, Phase: "Running", Ready: "1/1"},
		},
	})

	res, signalPanel, _, cov := mm.aggregateClusterDashboard(plane, NamespaceSnapshot{}, []string{ns}, 1, NodesSnapshot{}, "empty", ClusterDashboardListOptions{})
	if res.Pods != 1 {
		t.Fatalf("pods: got %d, want 1", res.Pods)
	}
	if signalPanel.PodRestartSignals != 1 || signalPanel.Total != 1 || len(signalPanel.Items) != 1 {
		t.Fatalf("pod restart signal not summarized: %+v", signalPanel)
	}
	if cov.ResourceTotalsCompleteness != "complete" {
		t.Fatalf("coverage: %+v", cov)
	}
}

func TestDetectPodWaitingReasonSignals(t *testing.T) {
	ns := "app"
	set := dashboardSnapshotSet{
		podsOK: true,
		pods: PodsSnapshot{Items: []dto.PodListItemDTO{
			{Name: "pull", Namespace: ns, Phase: "Pending", ContainerWaitingReasons: []string{"ImagePullBackOff", "ErrImagePull"}},
			{Name: "crash", Namespace: ns, Phase: "Running", Restarts: 7, ContainerWaitingReasons: []string{"CrashLoopBackOff"}},
			{Name: "wait", Namespace: ns, Phase: "Pending", ContainerWaitingReasons: []string{"ContainerCreating"}},
		}},
	}

	pullSignals := detectPodImagePullFailureSignals(time.Now(), ns, set)
	if len(pullSignals) != 1 || pullSignals[0].SignalType != "pod_image_pull_failure" || pullSignals[0].ResourceName != "pull" || pullSignals[0].Severity != "high" {
		t.Fatalf("image pull signals = %+v", pullSignals)
	}
	if !strings.Contains(pullSignals[0].ActualData, "ErrImagePull") || !strings.Contains(pullSignals[0].ActualData, "ImagePullBackOff") {
		t.Fatalf("image pull signal missing waiting reasons: %+v", pullSignals[0])
	}

	crashSignals := detectPodCrashLoopWaitingSignals(time.Now(), ns, set)
	if len(crashSignals) != 1 || crashSignals[0].SignalType != "pod_crash_loop_waiting" || crashSignals[0].ResourceName != "crash" || crashSignals[0].Severity != "high" {
		t.Fatalf("crash loop signals = %+v", crashSignals)
	}
}

func TestDetectPodUnschedulableSignals(t *testing.T) {
	ns := "app"
	set := dashboardSnapshotSet{
		podsOK: true,
		pods: PodsSnapshot{Items: []dto.PodListItemDTO{
			{Name: "new", Namespace: ns, Phase: "Pending", HealthReason: "Unschedulable", AgeSec: int64((5 * time.Minute).Seconds())},
			{Name: "old", Namespace: ns, Phase: "Pending", HealthReason: "Unschedulable", AgeSec: int64((45 * time.Minute).Seconds())},
			{Name: "other", Namespace: ns, Phase: "Pending", HealthReason: "ContainersNotReady", AgeSec: int64((45 * time.Minute).Seconds())},
		}},
	}
	got := detectPodUnschedulableSignals(time.Now(), ns, set)
	if len(got) != 2 {
		t.Fatalf("expected two unschedulable signals, got %+v", got)
	}
	if got[0].ResourceName != "new" || got[0].Severity != "medium" {
		t.Fatalf("new pod signal = %+v", got[0])
	}
	if got[1].ResourceName != "old" || got[1].Severity != "high" {
		t.Fatalf("old pod signal = %+v", got[1])
	}
}

func TestDetectDeploymentUnavailableSignalsFromList(t *testing.T) {
	ns := "app"
	set := dashboardSnapshotSet{
		depsOK: true,
		deps: DeploymentsSnapshot{Items: []dto.DeploymentListItemDTO{
			{Name: "stuck", Namespace: ns, Ready: "0/3", Available: 0, AgeSec: int64((20 * time.Minute).Seconds()), HealthBucket: deployBucketDegraded, RolloutNeedsAttention: true, Status: "Unavailable"},
			{Name: "young", Namespace: ns, Ready: "0/2", Available: 0, AgeSec: int64((2 * time.Minute).Seconds()), Status: "Progressing"},
			{Name: "healthy", Namespace: ns, Ready: "2/2", Available: 2, AgeSec: int64((30 * time.Minute).Seconds()), Status: "Available"},
			{Name: "scaled-zero", Namespace: ns, Ready: "0/0", Available: 0, AgeSec: int64((30 * time.Minute).Seconds())},
		}},
	}
	got := detectDeploymentUnavailableSignals(time.Now(), ns, set)
	if len(got) != 1 {
		t.Fatalf("expected one deployment signal, got %+v", got)
	}
	if got[0].SignalType != "deployment_unavailable" || got[0].ResourceName != "stuck" || got[0].Severity != "high" {
		t.Fatalf("deployment signal = %+v", got[0])
	}
}

func TestAggregateClusterDashboard_PodAndDeploymentFailureSignals(t *testing.T) {
	dm := NewManager(ManagerConfig{})
	mm := dm.(*manager)
	planeAny, _ := mm.PlaneForCluster(t.Context(), "ctx-failure-signals")
	plane := planeAny.(*clusterPlane)
	ns := "app"
	meta := SnapshotMetadata{ObservedAt: time.Now().UTC()}
	setClusterSnapshot(&plane.nsStore, NamespaceSnapshot{Meta: plane.snapshotMetaHot(time.Now().UTC()), Items: []dto.NamespaceListItemDTO{{Name: ns}}})
	setNamespacedSnapshot(&plane.podsStore, ns, PodsSnapshot{Meta: meta, Items: []dto.PodListItemDTO{
		{Name: "pull", Namespace: ns, Phase: "Pending", ContainerWaitingReasons: []string{"ImagePullBackOff"}},
		{Name: "crash", Namespace: ns, Phase: "Running", Restarts: 6, ContainerWaitingReasons: []string{"CrashLoopBackOff"}},
		{Name: "pending", Namespace: ns, Phase: "Pending", HealthReason: "Unschedulable", AgeSec: int64((40 * time.Minute).Seconds())},
	}})
	setNamespacedSnapshot(&plane.depsStore, ns, DeploymentsSnapshot{Meta: meta, Items: []dto.DeploymentListItemDTO{
		{Name: "api", Namespace: ns, Ready: "0/3", Available: 0, AgeSec: int64((20 * time.Minute).Seconds()), HealthBucket: deployBucketDegraded, RolloutNeedsAttention: true, Status: "Unavailable"},
	}})

	_, signalPanel, _, _ := mm.aggregateClusterDashboard(plane, NamespaceSnapshot{}, []string{ns}, 10, NodesSnapshot{}, "empty", ClusterDashboardListOptions{})
	wantTypes := map[string]bool{
		"pod_image_pull_failure": false,
		"pod_crash_loop_waiting": false,
		"pod_unschedulable":      false,
		"deployment_unavailable": false,
	}
	for _, item := range signalPanel.Items {
		if _, ok := wantTypes[item.SignalType]; ok {
			wantTypes[item.SignalType] = true
		}
	}
	for typ, found := range wantTypes {
		if !found {
			t.Fatalf("missing %s in dashboard signals: %+v", typ, signalPanel.Items)
		}
	}
}

func TestHPALegacySnapshotRowsRegistryAndFallbackAgree(t *testing.T) {
	const payload = `{"Meta":{"ObservedAt":"2025-01-01T00:00:00Z"},"Items":[
		{"name":"steady","scaleTargetRef":{"kind":"Deployment","name":"api"},"minReplicas":1,"maxReplicas":1,"currentReplicas":1,"desiredReplicas":1,"healthBucket":"degraded","needsAttention":true,"attentionReasons":["replicas are pinned at maxReplicas"]},
		{"name":"limited","scaleTargetRef":{"kind":"Deployment","name":"api"},"maxReplicas":4,"currentReplicas":3,"desiredReplicas":4,"conditions":[{"type":"ScalingLimited","status":"True","reason":"TooManyReplicas"}]},
		{"name":"metric","scaleTargetRef":{"kind":"Deployment","name":"api"},"maxReplicas":2,"currentReplicas":2,"desiredReplicas":2,"needsAttention":true,"attentionReasons":["replicas are pinned at maxReplicas","scaling is inactive: FailedGetResourceMetric"],"conditions":[{"type":"ScalingActive","status":"False","reason":"FailedGetResourceMetric"}]}
	]}`
	plane := &clusterPlane{hpaStore: newNamespacedSnapshotStore[HPAsSnapshot]()}
	if err := hydratePersistedNamespacedSnapshotInto(&plane.hpaStore, "apps", []byte(payload), 0); err != nil {
		t.Fatal(err)
	}
	snap, ok := peekNamespacedSnapshot(&plane.hpaStore, "apps")
	if !ok || len(snap.Items) != 3 {
		t.Fatalf("missing hydrated HPAs: %+v", snap)
	}
	registered := map[string][]ClusterDashboardSignal{}
	for _, signal := range detectDashboardSignals(time.Now(), "apps", dashboardSnapshotSet{hpas: snap, hpasOK: true}) {
		if signal.SignalType == "hpa_needs_attention" {
			registered[signal.Name] = append(registered[signal.Name], signal)
		}
	}
	want := map[string]string{"steady": "", "limited": "scale-up limited by maxReplicas: TooManyReplicas", "metric": "scaling is inactive: FailedGetResourceMetric"}
	for _, row := range EnrichHorizontalPodAutoscalerListItemsForAPI(snap.Items) {
		reason := want[row.Name]
		signals := registered[row.Name]
		fallback := fallbackNamespaceSignals(time.Now(), "apps", "HorizontalPodAutoscaler", row.Name, plane)
		if reason == "" {
			if row.NeedsAttention || len(row.AttentionReasons) != 0 || row.ListStatus != "healthy" || row.ListSignalSeverity != listSignalOK || row.ListSignalCount != 0 || len(signals) != 0 || len(fallback) != 0 {
				t.Fatalf("unexpected attention: row=%+v registry=%+v fallback=%+v", row, signals, fallback)
			}
			continue
		}
		if !row.NeedsAttention || len(row.AttentionReasons) != 1 || row.AttentionReasons[0] != reason || row.ListStatus != "degraded" || row.ListSignalSeverity != "medium" || row.ListSignalCount != 1 || len(signals) != 1 || signals[0].Severity != row.ListSignalSeverity || signals[0].ActualData != reason || len(fallback) != 1 || fallback[0].Severity != row.ListSignalSeverity || fallback[0].Reason != reason {
			t.Fatalf("want %q: row=%+v registry=%+v fallback=%+v", reason, row, signals, fallback)
		}
	}
}

func TestDetectServiceSignalsRequireCompleteEndpointCoverage(t *testing.T) {
	completeMeta := SnapshotMetadata{Coverage: CoverageClassFull, Completeness: CompletenessClassComplete}
	unknown := detectServiceNoReadyEndpointsSignals(time.Now(), "apps", dashboardSnapshotSet{
		svcsOK: true,
		svcs: ServicesSnapshot{Meta: completeMeta, Items: []dto.ServiceListItemDTO{{
			Name: "api", Namespace: "apps", Type: "ClusterIP", EndpointCoverage: "unknown",
		}}},
	})
	if len(unknown) != 0 {
		t.Fatalf("unknown EndpointSlice coverage emitted signals: %+v", unknown)
	}

	complete := detectServiceNoReadyEndpointsSignals(time.Now(), "apps", dashboardSnapshotSet{
		svcsOK: true,
		svcs: ServicesSnapshot{Meta: completeMeta, Items: []dto.ServiceListItemDTO{{
			Name: "api", Namespace: "apps", Type: "ClusterIP", EndpointCoverage: "complete",
		}}},
	})
	if len(complete) != 1 || complete[0].SignalType != "service_no_ready_endpoints" {
		t.Fatalf("complete zero-endpoint observation = %+v, want one service signal", complete)
	}
	for _, meta := range []SnapshotMetadata{
		{Coverage: CoverageClassPartial, Completeness: CompletenessClassComplete},
		{Coverage: CoverageClassFull, Completeness: CompletenessClassInexact},
	} {
		candidate := dashboardSnapshotSet{svcsOK: true, svcs: ServicesSnapshot{Meta: meta, Items: []dto.ServiceListItemDTO{{
			Name: "api", Namespace: "apps", Type: "ClusterIP", EndpointCoverage: "complete",
		}}}}
		if got := detectServiceConnectivitySignals(time.Now(), "apps", candidate); len(got) != 0 {
			t.Fatalf("incomplete Service snapshot %+v emitted signals: %+v", meta, got)
		}
	}
}

func TestServiceSelectorMatchMemoUsesCanonicalCollisionSafeKeys(t *testing.T) {
	first := make(map[string]string, 2)
	first["app"] = "api"
	first["tier"] = "backend"
	second := make(map[string]string, 2)
	second["tier"] = "backend"
	second["app"] = "api"
	if firstKey, secondKey := canonicalServiceSelectorKey(first), canonicalServiceSelectorKey(second); firstKey != secondKey {
		t.Fatalf("identical selectors produced different canonical keys: %q != %q", firstKey, secondKey)
	}
	if left, right := canonicalServiceSelectorKey(map[string]string{"a": "b,c=d"}), canonicalServiceSelectorKey(map[string]string{"a": "b", "c": "d"}); left == right {
		t.Fatalf("collision-like selectors aliased to key %q", left)
	}
	if left, right := canonicalServiceSelectorKey(map[string]string{"a": "b\x00c"}), canonicalServiceSelectorKey(map[string]string{"a\x00b": "c"}); left == right {
		t.Fatalf("NUL-containing selector components aliased to key %q", left)
	}

	meta := SnapshotMetadata{Coverage: CoverageClassFull, Completeness: CompletenessClassComplete}
	podIndex := buildPodLabelIndex(PodsSnapshot{Meta: meta, Items: []dto.PodListItemDTO{
		{Name: "api-0", Labels: map[string]string{"app": "api", "tier": "backend"}, LabelsObserved: true},
		{Name: "web-0", Labels: map[string]string{"app": "web", "tier": "backend"}, LabelsObserved: true},
	}}, true)
	memo := make(serviceSelectorMatchMemo)
	firstEvidence := serviceSelectorEvidenceFor(dto.ServiceListItemDTO{Type: "ClusterIP", Selector: first}, podIndex, memo)
	if firstEvidence.Coverage != "complete" || firstEvidence.MatchingPods != 1 {
		t.Fatalf("first selector evidence = %+v, want one matching Pod with complete coverage", firstEvidence)
	}
	// Changing the index after the first lookup makes a second scan return zero;
	// the identical, differently constructed selector must reuse the memoized count.
	podIndex.labels[0]["app"] = "changed-after-first-evaluation"
	secondEvidence := serviceSelectorEvidenceFor(dto.ServiceListItemDTO{Type: "ClusterIP", Selector: second}, podIndex, memo)
	if secondEvidence.Coverage != "complete" || secondEvidence.MatchingPods != 1 {
		t.Fatalf("memoized selector evidence = %+v, want the original matching Pod count", secondEvidence)
	}
	if len(memo) != 1 {
		t.Fatalf("identical selectors populated %d memo entries, want 1", len(memo))
	}
	for _, inapplicable := range []dto.ServiceListItemDTO{
		{Type: "ClusterIP"},
		{Type: "ExternalName", Selector: first},
	} {
		if evidence := serviceSelectorEvidenceFor(inapplicable, podIndex, memo); evidence.Coverage != "not_applicable" {
			t.Fatalf("inapplicable Service selector evidence = %+v", evidence)
		}
	}
	if len(memo) != 1 {
		t.Fatalf("selectorless or ExternalName Service populated the selector memo: %+v", memo)
	}
}

func TestServiceSelectorEvidenceSeparatesNoMatchFromNoReadyEndpoints(t *testing.T) {
	completePods := SnapshotMetadata{Coverage: CoverageClassFull, Completeness: CompletenessClassComplete}
	completeServices := SnapshotMetadata{Coverage: CoverageClassFull, Completeness: CompletenessClassComplete}
	service := dto.ServiceListItemDTO{
		Name: "api", Namespace: "apps", Type: "ClusterIP",
		Selector: map[string]string{"app": "api"}, EndpointCoverage: "complete",
	}

	noMatch := dashboardSnapshotSet{
		svcsOK: true,
		svcs:   ServicesSnapshot{Meta: completeServices, Items: []dto.ServiceListItemDTO{service}},
		podsOK: true,
		pods: PodsSnapshot{Meta: completePods, Items: []dto.PodListItemDTO{{
			Name: "web-0", Labels: map[string]string{"app": "web"}, LabelsObserved: true,
		}}},
	}
	selectorSignals := detectServiceNoMatchingCachedPodsSignals(time.Now(), "apps", noMatch)
	if len(selectorSignals) != 1 || selectorSignals[0].SignalType != "service_no_matching_cached_pods" {
		t.Fatalf("complete no-match evidence = %+v, want selector-specific signal", selectorSignals)
	}
	if generic := detectServiceNoReadyEndpointsSignals(time.Now(), "apps", noMatch); len(generic) != 0 {
		t.Fatalf("complete no-match evidence also emitted generic endpoint signal: %+v", generic)
	}
	empty := noMatch
	empty.pods.Items = nil
	if got := detectServiceNoMatchingCachedPodsSignals(time.Now(), "apps", empty); len(got) != 1 {
		t.Fatalf("complete empty Pod snapshot = %+v, want selector-specific signal", got)
	}
	for _, excluded := range []dto.ServiceListItemDTO{
		{Name: "selectorless", Type: "ClusterIP", EndpointCoverage: "complete"},
		{Name: "external", Type: "ExternalName", Selector: map[string]string{"app": "api"}, EndpointCoverage: "complete"},
	} {
		candidate := noMatch
		candidate.svcs.Items = []dto.ServiceListItemDTO{excluded}
		if got := detectServiceNoMatchingCachedPodsSignals(time.Now(), "apps", candidate); len(got) != 0 {
			t.Fatalf("Service %q emitted inapplicable selector signal: %+v", excluded.Name, got)
		}
	}

	matching := noMatch
	matching.pods.Items = []dto.PodListItemDTO{{
		Name: "api-0", Labels: map[string]string{"app": "api"}, LabelsObserved: true,
	}}
	if got := detectServiceNoMatchingCachedPodsSignals(time.Now(), "apps", matching); len(got) != 0 {
		t.Fatalf("matching Pod emitted selector signal: %+v", got)
	}
	generic := detectServiceNoReadyEndpointsSignals(time.Now(), "apps", matching)
	if len(generic) != 1 || generic[0].SignalType != "service_no_ready_endpoints" || !strings.Contains(generic[0].ActualData, "1 matching cached Pods") {
		t.Fatalf("matching Pod with zero endpoints = %+v, want evidence-rich endpoint signal", generic)
	}

	hydrated := noMatch
	hydrated.pods.Items = []dto.PodListItemDTO{{Name: "persisted-without-labels"}}
	for name, candidate := range map[string]dashboardSnapshotSet{
		"hydrated labels": hydrated,
		"unavailable Pods": func() dashboardSnapshotSet {
			value := noMatch
			value.podsOK = false
			return value
		}(),
		"inexact Pods": func() dashboardSnapshotSet {
			value := noMatch
			value.pods.Meta.Completeness = CompletenessClassInexact
			return value
		}(),
	} {
		if got := detectServiceConnectivitySignals(time.Now(), "apps", candidate); len(got) != 1 || got[0].SignalType != "service_no_ready_endpoints" || strings.Contains(got[0].ActualData, "Pods") {
			t.Fatalf("%s should report only the independently observed empty endpoints: %+v", name, got)
		}
	}
}

func BenchmarkDetectServiceConnectivitySignalsIndexed(b *testing.B) {
	meta := SnapshotMetadata{Coverage: CoverageClassFull, Completeness: CompletenessClassComplete}
	pods := make([]dto.PodListItemDTO, 10_000)
	for i := range pods {
		pods[i] = dto.PodListItemDTO{
			Name:           fmt.Sprintf("pod-%d", i),
			Labels:         map[string]string{"app": fmt.Sprintf("app-%d", i%1_000), "tier": "backend"},
			LabelsObserved: true,
		}
	}
	services := make([]dto.ServiceListItemDTO, 500)
	for i := range services {
		services[i] = dto.ServiceListItemDTO{
			Name:             fmt.Sprintf("service-%d", i),
			Type:             "ClusterIP",
			Selector:         map[string]string{"app": fmt.Sprintf("app-%d", i), "tier": "backend"},
			EndpointCoverage: "complete",
			EndpointsReady:   1,
		}
	}
	snapshots := dashboardSnapshotSet{
		svcsOK: true, svcs: ServicesSnapshot{Meta: meta, Items: services},
		podsOK: true, pods: PodsSnapshot{Meta: meta, Items: pods},
	}
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if got := detectServiceConnectivitySignals(time.Now(), "apps", snapshots); len(got) != 0 {
			b.Fatalf("healthy indexed fixtures emitted signals: %+v", got)
		}
	}
}

func BenchmarkDetectServiceConnectivitySignalsSharedBroadSelector(b *testing.B) {
	meta := SnapshotMetadata{Coverage: CoverageClassFull, Completeness: CompletenessClassComplete}
	pods := make([]dto.PodListItemDTO, 10_000)
	for i := range pods {
		pods[i] = dto.PodListItemDTO{
			Name:           fmt.Sprintf("pod-%d", i),
			Labels:         map[string]string{"app": fmt.Sprintf("app-%d", i%1_000), "tier": "backend"},
			LabelsObserved: true,
		}
	}
	services := make([]dto.ServiceListItemDTO, 500)
	for i := range services {
		services[i] = dto.ServiceListItemDTO{
			Name:             fmt.Sprintf("service-%d", i),
			Type:             "ClusterIP",
			Selector:         map[string]string{"tier": "backend"},
			EndpointCoverage: "complete",
			EndpointsReady:   1,
		}
	}
	snapshots := dashboardSnapshotSet{
		svcsOK: true, svcs: ServicesSnapshot{Meta: meta, Items: services},
		podsOK: true, pods: PodsSnapshot{Meta: meta, Items: pods},
	}
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if got := detectServiceConnectivitySignals(time.Now(), "apps", snapshots); len(got) != 0 {
			b.Fatalf("healthy shared-selector fixture emitted signals: %+v", got)
		}
	}
}

func TestIngressBackendIntegritySignalsUseCompleteCachedEvidence(t *testing.T) {
	complete := SnapshotMetadata{Coverage: CoverageClassFull, Completeness: CompletenessClassComplete}
	snapshots := dashboardSnapshotSet{
		ingsOK: true,
		ings: IngressesSnapshot{Items: []dto.IngressListItemDTO{{
			Name: "public", Namespace: "apps", BackendsObserved: true,
			Backends: []dto.IngressBackendReferenceDTO{
				{ServiceName: "missing", ServicePort: "80", Host: "app.example", Path: "/missing"},
				{ServiceName: "missing-two", ServicePort: "443", Host: "app.example", Path: "/missing-two"},
				{ServiceName: "missing", ServicePort: "80", Host: "duplicate.example", Path: "/missing"},
				{ServiceName: "api", ServicePort: "admin", Host: "app.example", Path: "/admin"},
				{ServiceName: "web", ServicePort: "8080", Host: "app.example", Path: "/"},
				{ServiceName: "web", ServicePort: "8080", Host: "www.example", Path: "/"},
				{ServiceName: "named", ServicePort: "http", Host: "app.example", Path: "/named"},
				{ServiceName: "external", ServicePort: "https", Host: "app.example", Path: "/external"},
				{ServiceName: "unknown", ServicePort: "http", Host: "app.example", Path: "/unknown"},
			},
		}}},
		svcsOK: true,
		svcs: ServicesSnapshot{Meta: complete, Items: []dto.ServiceListItemDTO{
			{Name: "api", Namespace: "apps", PortsObserved: true, Ports: []dto.ServicePortDTO{{Name: "http", Port: 80}}, EndpointCoverage: "complete", EndpointsReady: 1},
			{Name: "web", Namespace: "apps", PortsObserved: true, Ports: []dto.ServicePortDTO{{Name: "http", Port: 8080}}, EndpointCoverage: "complete"},
			{Name: "named", Namespace: "apps", PortsObserved: true, Ports: []dto.ServicePortDTO{{Name: "http", Port: 8081}}, EndpointCoverage: "complete", EndpointsReady: 1},
			{Name: "external", Namespace: "apps", Type: "ExternalName", PortsObserved: true, Ports: []dto.ServicePortDTO{{Name: "https", Port: 443}}, EndpointCoverage: "complete"},
			{Name: "unknown", Namespace: "apps", PortsObserved: true, Ports: []dto.ServicePortDTO{{Name: "http", Port: 80}}, EndpointCoverage: "unknown"},
		}},
	}

	signals := detectIngressBackendIntegritySignals(time.Now(), "apps", snapshots)
	counts := map[string]int{}
	for _, signal := range signals {
		counts[signal.SignalType]++
		if signal.ActualData == "" || signal.CalculatedData == "" {
			t.Fatalf("backend signal lacks evidence: %+v", signal)
		}
	}
	want := map[string]int{
		"ingress_backend_service_missing":    2,
		"ingress_backend_port_missing":       1,
		"ingress_backend_no_ready_endpoints": 1,
	}
	if !reflect.DeepEqual(counts, want) {
		t.Fatalf("backend signal counts = %#v, want %#v; signals=%+v", counts, want, signals)
	}
	missingKeys := map[string]struct{}{}
	for _, signal := range signals {
		if signal.SignalType == "ingress_backend_service_missing" {
			missingKeys[signal.HistoryKey] = struct{}{}
		}
	}
	if len(missingKeys) != 2 {
		t.Fatalf("distinct missing backends history keys = %#v, want 2", missingKeys)
	}
	projected := dedupeNamespaceSignals(namespaceInsightSignalsFromDashboard(signals))
	if len(projected) != len(signals) {
		t.Fatalf("namespace projection collapsed backend-specific signals: got %d, want %d", len(projected), len(signals))
	}
	m := &manager{
		signalHistory: map[string]map[string]SignalHistoryRecord{"ctx": {}},
		signalAck:     map[string]map[string]SignalAcknowledgementRecord{"ctx": {}},
	}
	attached := m.attachSignalHistory("ctx", time.Now(), signals...)
	if len(attached) != len(signals) || len(m.signalHistory["ctx"]) != len(signals) {
		t.Fatalf("history collapsed backend signals: attached=%d records=%d signals=%d", len(attached), len(m.signalHistory["ctx"]), len(signals))
	}
	for key := range missingKeys {
		if rec := m.signalHistory["ctx"][key]; rec.SeenCount != 1 {
			t.Fatalf("backend history %q seen count = %d, want 1", key, rec.SeenCount)
		}
	}

	unknown := snapshots
	unknown.svcs.Meta.Coverage = CoverageClassPartial
	if got := detectIngressBackendIntegritySignals(time.Now(), "apps", unknown); len(got) != 0 {
		t.Fatalf("partial Service coverage emitted backend signals: %+v", got)
	}

	legacy := snapshots
	legacy.ings.Items = []dto.IngressListItemDTO{{
		Name: "legacy", BackendsObserved: true,
		Backends: []dto.IngressBackendReferenceDTO{{ServiceName: "api", ServicePort: "admin"}},
	}}
	legacy.svcs.Items[0].PortsObserved = false
	if got := detectIngressBackendIntegritySignals(time.Now(), "apps", legacy); len(got) != 0 {
		t.Fatalf("legacy ports-unknown Service emitted port signal: %+v", got)
	}
}

func TestDetectDashboardSignalsRanksSignals(t *testing.T) {
	now := time.Now().UTC()
	ns := "app"
	signals := detectDashboardSignals(now, ns, dashboardSnapshotSet{
		pods:    PodsSnapshot{Items: nil},
		podsOK:  true,
		deps:    DeploymentsSnapshot{Items: nil},
		depsOK:  true,
		ds:      DaemonSetsSnapshot{Items: nil},
		dsOK:    true,
		sts:     StatefulSetsSnapshot{Items: nil},
		stsOK:   true,
		rs:      ReplicaSetsSnapshot{Items: nil},
		rsOK:    true,
		jobs:    JobsSnapshot{Items: []dto.JobDTO{{Name: "failed", Namespace: ns, Status: "Failed", Failed: 1}}},
		jobsOK:  true,
		cjs:     CronJobsSnapshot{Items: []dto.CronJobDTO{{Name: "stale", Namespace: ns, AgeSec: int64((48 * time.Hour).Seconds())}}},
		cjsOK:   true,
		svcs:    ServicesSnapshot{Meta: SnapshotMetadata{Coverage: CoverageClassFull, Completeness: CompletenessClassComplete}, Items: []dto.ServiceListItemDTO{{Name: "svc", Namespace: ns, EndpointCoverage: "complete", EndpointsReady: 0, EndpointsNotReady: 1}}},
		svcsOK:  true,
		ings:    IngressesSnapshot{Items: []dto.IngressListItemDTO{{Name: "ing", Namespace: ns, Hosts: []string{"app.example"}}}},
		ingsOK:  true,
		pvcs:    PVCsSnapshot{Items: []dto.PersistentVolumeClaimDTO{{Name: "data", Namespace: ns, Phase: "Pending", AgeSec: int64((48 * time.Hour).Seconds())}}},
		pvcsOK:  true,
		cms:     ConfigMapsSnapshot{Items: []dto.ConfigMapDTO{{Name: "empty-cm", Namespace: ns}}},
		cmsOK:   true,
		secs:    SecretsSnapshot{Items: []dto.SecretDTO{{Name: "empty-secret", Namespace: ns}}},
		secsOK:  true,
		sas:     ServiceAccountsSnapshot{Items: []dto.ServiceAccountListItemDTO{{Name: "builder", Namespace: ns, AgeSec: int64((48 * time.Hour).Seconds())}}},
		sasOK:   true,
		roles:   RolesSnapshot{Items: []dto.RoleListItemDTO{{Name: "wide-role", Namespace: ns, RulesCount: 12}}},
		rolesOK: true,
		roleBindings: RoleBindingsSnapshot{Items: []dto.RoleBindingListItemDTO{{
			Name:          "wide-binding",
			Namespace:     ns,
			RoleRefKind:   "Role",
			SubjectsCount: 12,
		}}},
		roleBindingsOK: true,
		helmReleases:   HelmReleasesSnapshot{Items: []dto.HelmReleaseDTO{{Name: "rel", Namespace: ns, Status: "pending-upgrade", Updated: now.Add(-time.Hour).Unix()}}},
		helmOK:         true,
	})
	summary := summarizeDashboardSignals(signals, 3, ClusterDashboardListOptions{SignalsFilter: "top", SignalsLimit: len(signals)})
	if summary.Total != len(signals) || summary.High < 2 || summary.EmptyConfigMaps != 1 || summary.EmptySecrets != 1 ||
		summary.ServiceWarnings != 1 || summary.IngressWarnings != 1 || summary.PVCWarnings != 1 ||
		summary.RoleWarnings != 1 || summary.RoleBindingWarnings != 1 {
		t.Fatalf("summary %+v signals %+v", summary, signals)
	}
	if len(summary.Top) != 3 {
		t.Fatalf("top not capped: %+v", summary.Top)
	}
	if summary.Top[0].Kind != "HelmRelease" || summary.Top[1].Kind != "Job" || summary.Top[2].Kind != "CronJob" {
		t.Fatalf("top not ordered by attention priority: %+v", summary.Top)
	}
	if summary.Top[0].SignalType != "stale_transitional_helm_release" || summary.Top[0].ResourceKind != "HelmRelease" || summary.Top[0].ResourceName != "rel" {
		t.Fatalf("top signal identity not populated: %+v", summary.Top[0])
	}
	if summary.Top[0].Scope != "namespace" || summary.Top[0].ScopeLocation != ns || summary.Top[0].ActualData == "" || summary.Top[0].CalculatedData == "" {
		t.Fatalf("top signal scope/data not populated: %+v", summary.Top[0])
	}
	if summary.ItemsTotal != 3 || len(summary.Items) != 3 || summary.ItemsHasMore {
		t.Fatalf("top items should be capped: %+v", summary)
	}
}

func TestSummarizeDashboardSignalsPrefersHigherValueKindsOverScore(t *testing.T) {
	summary := summarizeDashboardSignals([]ClusterDashboardSignal{
		{Kind: "Job", Severity: "high", Score: 95, Namespace: "ns", Name: "job-a"},
		{Kind: "HelmRelease", Severity: "high", Score: 86, Namespace: "ns", Name: "rel-a"},
		{Kind: "Secret", Severity: "high", Score: 99, Namespace: "ns", Name: "sec-a"},
	}, 10, ClusterDashboardListOptions{SignalsLimit: 10})

	if len(summary.Top) != 3 {
		t.Fatalf("top len = %d", len(summary.Top))
	}
	if summary.Top[0].Kind != "HelmRelease" || summary.Top[1].Kind != "Job" || summary.Top[2].Kind != "Secret" {
		t.Fatalf("unexpected attention ordering: %+v", summary.Top)
	}
}

func TestSummarizeDashboardSignalsFiltersAndPaginatesItems(t *testing.T) {
	summary := summarizeDashboardSignals([]ClusterDashboardSignal{
		{Kind: "Job", Severity: "high", Score: 95, Namespace: "team-a", Name: "api-migrate"},
		{Kind: "Job", Severity: "high", Score: 90, Namespace: "team-b", Name: "worker-migrate"},
		{Kind: "Secret", Severity: "low", Score: 30, Namespace: "team-a", Name: "empty-secret"},
		{Kind: "Service", Severity: "medium", Score: 70, Namespace: "team-a", Name: "api"},
	}, 10, ClusterDashboardListOptions{
		SignalsFilter: "high",
		SignalsQuery:  "migrate",
		SignalsOffset: 1,
		SignalsLimit:  1,
	})

	if summary.Total != 4 || summary.High != 2 || summary.Medium != 1 || summary.Low != 1 {
		t.Fatalf("global counts should ignore page filters: %+v", summary)
	}
	if summary.ItemsTotal != 2 || summary.ItemsOffset != 1 || summary.ItemsLimit != 1 || summary.ItemsHasMore {
		t.Fatalf("page metadata mismatch: %+v", summary)
	}
	if len(summary.Items) != 1 || summary.Items[0].Name != "worker-migrate" {
		t.Fatalf("unexpected page items: %+v", summary.Items)
	}
}

func TestAggregateDashboardSignalSuppressionRebuildsVisibleSummary(t *testing.T) {
	mm := NewManager(ManagerConfig{}).(*manager)
	planeAny, _ := mm.PlaneForCluster(t.Context(), "ctx-dashboard-suppression")
	plane := planeAny.(*clusterPlane)
	ns := "apps"
	setClusterSnapshot(&plane.nsStore, NamespaceSnapshot{Meta: plane.snapshotMetaHot(time.Now().UTC()), Items: []dto.NamespaceListItemDTO{{Name: ns}}})
	meta := SnapshotMetadata{ObservedAt: time.Now().UTC()}
	setNamespacedSnapshot(&plane.podsStore, ns, PodsSnapshot{Meta: meta, Items: []dto.PodListItemDTO{{Name: "api", Namespace: ns, Restarts: 12, Phase: "Running", Ready: "1/1"}}})
	setNamespacedSnapshot(&plane.secsStore, ns, SecretsSnapshot{Meta: meta, Items: []dto.SecretDTO{{Name: "empty", Namespace: ns}}})

	_, initial, _, _ := mm.aggregateClusterDashboard(plane, NamespaceSnapshot{}, []string{ns}, 1, NodesSnapshot{}, "empty", ClusterDashboardListOptions{SignalsLimit: 20})
	var restart ClusterDashboardSignal
	for _, item := range initial.Items {
		if item.SignalType == "pod_restarts" {
			restart = item
		}
	}
	if restart.HistoryKey == "" || restart.StateFingerprint == "" {
		t.Fatalf("initial detector signal missing suppression identity: %+v", initial.Items)
	}
	if _, err := mm.suppressSignalAt(plane.name, SignalSuppressionRequest{HistoryKey: restart.HistoryKey, Mode: SignalSuppressionModeUntilChanged, BaselineFingerprint: restart.StateFingerprint, Comment: "rollout"}, time.Now().UTC()); err != nil {
		t.Fatal(err)
	}

	_, panel, _, _ := mm.aggregateClusterDashboard(plane, NamespaceSnapshot{}, []string{ns}, 1, NodesSnapshot{}, "empty", ClusterDashboardListOptions{SignalsFilter: "high", SignalsQuery: "does-not-match", SignalsOffset: 99, SignalsLimit: 1})
	for _, item := range panel.Items {
		if item.SignalType == "pod_restarts" {
			t.Fatalf("suppressed detector remained visible: %+v", panel.Items)
		}
	}
	if panel.Total != 1 || panel.PodRestartSignals != 0 || panel.High != 0 || panel.EmptySecrets != 1 {
		t.Fatalf("visible summary was not rebuilt solely from visible rows: %+v", panel)
	}
	if panel.Suppressed != (SignalSuppressionSummary{Total: 1, UntilChanged: 1}) || len(panel.SuppressedItems) != 1 {
		t.Fatalf("suppressed summary/list = %+v / %+v", panel.Suppressed, panel.SuppressedItems)
	}
	got := panel.SuppressedItems[0]
	if got.HistoryKey != restart.HistoryKey || got.StateFingerprint != restart.StateFingerprint || got.Suppression == nil || got.Suppression.Comment != "rollout" {
		t.Fatalf("suppressed item metadata = %+v", got)
	}

	setNamespacedSnapshot(&plane.podsStore, ns, PodsSnapshot{Meta: meta, Items: []dto.PodListItemDTO{{Name: "api", Namespace: ns, Restarts: 13, Phase: "Running", Ready: "1/1"}}})
	_, changed, _, _ := mm.aggregateClusterDashboard(plane, NamespaceSnapshot{}, []string{ns}, 1, NodesSnapshot{}, "empty", ClusterDashboardListOptions{SignalsLimit: 20})
	if changed.Suppressed.Total != 0 {
		t.Fatalf("changed evidence remained suppressed: %+v", changed.Suppressed)
	}
	var changedRestart *ClusterDashboardSignal
	for i := range changed.Items {
		if changed.Items[i].SignalType == "pod_restarts" {
			changedRestart = &changed.Items[i]
		}
	}
	if changedRestart == nil || changedRestart.StateFingerprint == restart.StateFingerprint {
		t.Fatalf("changed detector did not become visible with new fingerprint: %+v", changed.Items)
	}
}

func TestAggregateDashboardSuppressedItemsCapPreservesExactTotalAndIgnoresVisibleOptions(t *testing.T) {
	mm := NewManager(ManagerConfig{}).(*manager)
	planeAny, _ := mm.PlaneForCluster(t.Context(), "ctx-dashboard-suppression-cap")
	plane := planeAny.(*clusterPlane)
	ns := "apps"
	setClusterSnapshot(&plane.nsStore, NamespaceSnapshot{Meta: plane.snapshotMetaHot(time.Now().UTC()), Items: []dto.NamespaceListItemDTO{{Name: ns}}})
	items := make([]dto.PodListItemDTO, SignalSuppressionProjectionSampleLimit+2)
	for i := range items {
		items[i] = dto.PodListItemDTO{Name: fmt.Sprintf("pod-%03d", i), Namespace: ns, Restarts: 12, Phase: "Running", Ready: "1/1"}
	}
	setNamespacedSnapshot(&plane.podsStore, ns, PodsSnapshot{Meta: SnapshotMetadata{ObservedAt: time.Now().UTC()}, Items: items})
	mm.aggregateClusterDashboard(plane, NamespaceSnapshot{}, []string{ns}, len(items), NodesSnapshot{}, "empty", ClusterDashboardListOptions{SignalsLimit: 1})
	now := time.Now().UTC()
	records := make(map[string]SignalSuppressionRecord, len(mm.signalHistory[plane.name]))
	for key := range mm.signalHistory[plane.name] {
		records[key] = SignalSuppressionRecord{Mode: SignalSuppressionModeSnooze, CreatedAt: now.Add(-time.Minute).Unix(), UpdatedAt: now.Add(-time.Minute).Unix(), ExpiresAt: now.Add(-time.Minute).Unix() + SignalSuppressionDurationOneHourSeconds, FingerprintVersion: SignalFingerprintVersion}
	}
	mm.signalSuppressionsMu.Lock()
	mm.signalSuppressions[plane.name] = records
	mm.signalSuppressionsMu.Unlock()
	_, panel, _, _ := mm.aggregateClusterDashboard(plane, NamespaceSnapshot{}, []string{ns}, len(items), NodesSnapshot{}, "empty", ClusterDashboardListOptions{SignalsFilter: "low", SignalsQuery: "absent", SignalsOffset: 999, SignalsLimit: 1})
	if panel.Suppressed.Total != len(items) || len(panel.SuppressedItems) != SignalSuppressionProjectionSampleLimit {
		t.Fatalf("suppressed cap lost exact summary: summary=%+v list=%d", panel.Suppressed, len(panel.SuppressedItems))
	}
	for i := 1; i < len(panel.SuppressedItems); i++ {
		if dashboardSignalLess(panel.SuppressedItems[i], panel.SuppressedItems[i-1]) {
			t.Fatalf("suppressed list is not priority sorted at %d", i)
		}
	}
}

func TestSummarizeDashboardSignalsFiltersByResourceTags(t *testing.T) {
	tagOptions := ClusterDashboardResourceTagsOptions{
		Enabled:              true,
		InheritNamespaceTags: true,
		Context:              "kind",
		Definitions: []ClusterDashboardResourceTagDefinition{
			{ID: "team", Name: "Team", Color: "#1e88e5"},
			{ID: "incident", Name: "Incident", Color: "#d81b60"},
		},
		Assignments: map[string][]string{
			"kind/namespaces//team-a":         {"team"},
			"kind/jobs/team-b/worker-migrate": {"incident"},
		},
	}
	summary := summarizeDashboardSignals([]ClusterDashboardSignal{
		{Kind: "Job", ResourceKind: "Job", ResourceName: "api-migrate", Severity: "high", Score: 95, Namespace: "team-a", Name: "api-migrate"},
		{Kind: "Job", ResourceKind: "Job", ResourceName: "worker-migrate", Severity: "high", Score: 90, Namespace: "team-b", Name: "worker-migrate"},
		{Kind: "Secret", ResourceKind: "Secret", ResourceName: "empty-secret", Severity: "low", Score: 30, Namespace: "team-c", Name: "empty-secret"},
	}, 10, ClusterDashboardListOptions{
		SignalsFilter: "tag:team",
		SignalsLimit:  10,
		ResourceTags:  tagOptions,
	})

	if summary.ItemsTotal != 1 || len(summary.Items) != 1 || summary.Items[0].Name != "api-migrate" {
		t.Fatalf("expected inherited namespace tag to match team-a job, got %+v", summary.Items)
	}
	if !dashboardSignalFilterExists(summary.Filters, "tag:team", "Team", 1) {
		t.Fatalf("expected team tag filter count, got %+v", summary.Filters)
	}
	if !dashboardSignalFilterExists(summary.Filters, "tag:incident", "Incident", 1) {
		t.Fatalf("expected incident tag filter count, got %+v", summary.Filters)
	}
}

func TestSummarizeDashboardSignalsFiltersByAutoResourceTags(t *testing.T) {
	tagOptions := ClusterDashboardResourceTagsOptions{
		Enabled:              true,
		InheritNamespaceTags: true,
		Context:              "kind",
		Definitions: []ClusterDashboardResourceTagDefinition{
			{ID: "prod", Name: "Prod", Color: "#d32f2f"},
			{ID: "team", Name: "Team", Color: "#1e88e5"},
			{ID: "platform", Name: "Platform", Color: "#43a047"},
		},
		AutoTagRules: []ClusterDashboardResourceAutoTagRule{
			{
				ID:        "prod-name",
				Enabled:   true,
				TagIDs:    []string{"prod"},
				Context:   "kind",
				Resources: []string{"jobs"},
				Source:    "name",
				Pattern:   "^prod-",
			},
			{
				ID:        "team-namespace",
				Enabled:   true,
				TagIDs:    []string{"team"},
				Context:   "kind",
				Resources: []string{"namespaces"},
				Source:    "name",
				Pattern:   "^team-a$",
			},
			{
				ID:        "platform-label",
				Enabled:   true,
				TagIDs:    []string{"platform"},
				Context:   "kind",
				Resources: []string{"secrets"},
				Source:    "label",
				Key:       "team",
				Pattern:   "platform",
			},
		},
	}
	summary := summarizeDashboardSignals([]ClusterDashboardSignal{
		{Kind: "Job", ResourceKind: "Job", ResourceName: "prod-migrate", Severity: "high", Score: 95, Namespace: "team-a", Name: "prod-migrate"},
		{Kind: "Secret", ResourceKind: "Secret", ResourceName: "token", Severity: "low", Score: 35, Namespace: "team-b", Name: "token", Labels: map[string]string{"team": "platform"}},
	}, 10, ClusterDashboardListOptions{
		SignalsFilter: "tag:team",
		SignalsLimit:  10,
		ResourceTags:  tagOptions,
	})

	if summary.ItemsTotal != 1 || len(summary.Items) != 1 || summary.Items[0].Name != "prod-migrate" {
		t.Fatalf("expected namespace auto-tag to inherit to team-a job, got %+v", summary.Items)
	}
	if !dashboardSignalFilterExists(summary.Filters, "tag:prod", "Prod", 1) {
		t.Fatalf("expected prod auto-tag filter count, got %+v", summary.Filters)
	}
	if !dashboardSignalFilterExists(summary.Filters, "tag:team", "Team", 1) {
		t.Fatalf("expected inherited namespace auto-tag filter count, got %+v", summary.Filters)
	}
	if !dashboardSignalFilterExists(summary.Filters, "tag:platform", "Platform", 1) {
		t.Fatalf("expected label auto-tag filter count, got %+v", summary.Filters)
	}
}

func TestSummarizeDashboardSignalsCombinedOptionsRespectOtherDimensions(t *testing.T) {
	summary := summarizeDashboardSignals([]ClusterDashboardSignal{
		dashboardSignalItem("abnormal_job", "Job", "team-a", "api-migrate", "high", 95, "Job failed recently.", "high", "jobs"),
		dashboardSignalItem("empty_secret", "Secret", "team-a", "empty-secret", "low", 35, "Secret has no data keys.", "high", "secrets"),
		dashboardSignalItem("abnormal_job", "Job", "team-b", "worker-migrate", "medium", 70, "Job is running long.", "medium", "jobs"),
		dashboardSignalItem("service_no_ready_endpoints", "Service", "team-a", "api", "medium", 60, "Service has no ready endpoints.", "medium", "services"),
	}, 10, ClusterDashboardListOptions{
		SignalsFilter:   "high,kind:Job",
		SignalsCombined: true,
		SignalsLimit:    10,
	})

	if summary.ItemsTotal != 1 || len(summary.Items) != 1 || summary.Items[0].Name != "api-migrate" {
		t.Fatalf("expected only the high Job signal, got %+v", summary)
	}
	if !dashboardSignalFilterExists(summary.Filters, "high", "High severity", 1) {
		t.Fatalf("expected high severity count to narrow to the combined match: %+v", summary.Filters)
	}
	if !dashboardSignalFilterExists(summary.Filters, "kind:Job", "Job", 1) {
		t.Fatalf("expected only the high Job in the option count: %+v", summary.Filters)
	}
	if dashboardSignalFilterExists(summary.Filters, "kind:Service", "Service", 1) || !dashboardSignalFilterExists(summary.Filters, "medium", "Medium severity", 1) {
		t.Fatalf("expected no Service candidate but a medium Job alternative: %+v", summary.Filters)
	}
}

func TestSummarizeDashboardSignalsAllNamespacesBeyondTop(t *testing.T) {
	rows := []ClusterDashboardSignal{{Kind: "Pod", Name: "last", Namespace: "load-test", Severity: "low"}}
	for i := 0; i < 12; i++ {
		rows = append(rows, ClusterDashboardSignal{Kind: "Job", Name: "job", Namespace: fmt.Sprintf("prod-%d", i), Severity: "high"})
	}
	opts := ClusterDashboardListOptions{SignalsFilter: "top", SignalsLimit: 1}
	top := summarizeDashboardSignals(rows, 2, opts)
	if top.ItemsTotal != 2 || !dashboardSignalFilterExists(top.Filters, "namespace:load-test", "load-test", 1) {
		t.Fatal("namespace missing outside priority cap")
	}
	opts.SignalsFilter = "all"
	opts.SignalsOffset = 12
	all := summarizeDashboardSignals(rows, 2, opts)
	if all.ItemsTotal != 13 || len(all.Items) != 1 || all.Items[0].Namespace != "load-test" || !dashboardSignalFilterExists(all.Filters, "all", "All", 13) {
		t.Fatal("All should page beyond Top")
	}
	opts.SignalsOffset = 0
	opts.SignalsFilter = "namespace:load-test"
	if got := summarizeDashboardSignals(rows, 2, opts); got.ItemsTotal != 1 || got.Items[0].Name != "last" {
		t.Fatal("selected namespace not applied")
	}
}

func TestSummarizeDashboardSignalsContextualNamespaceCandidates(t *testing.T) {
	signals := []ClusterDashboardSignal{
		{Kind: "HelmRelease", Name: "sync-one", Namespace: "west", Severity: "high"},
		{Kind: "HelmRelease", Name: "sync-two", Namespace: "east", Severity: "high", Acknowledged: true},
		{Kind: "HelmRelease", Name: "other", Namespace: "hidden", Severity: "high"},
		{Kind: "HelmRelease", Name: "sync-low", Namespace: "south", Severity: "low"},
	}
	// Higher-ranked namespaces do not match the kind.
	for i := 0; i < 6; i++ {
		signals = append(signals, ClusterDashboardSignal{Kind: "Job", Name: "sync-job", Namespace: fmt.Sprintf("aaa-%d", i), Severity: "high"})
	}
	opts := ClusterDashboardListOptions{SignalsCombined: true, SignalsFilter: "high,kind:HelmRelease", SignalsQuery: "SYNC", SignalsLimit: 1, SignalsOffset: 1, SignalsFavouriteNamespaces: []string{"west", "south"}, SignalsRecentNamespaces: []string{"east", "hidden"}, ResourceTags: ClusterDashboardResourceTagsOptions{Enabled: true, Context: "kind", InheritNamespaceTags: true, Definitions: []ClusterDashboardResourceTagDefinition{{ID: "tagged"}}, Assignments: map[string][]string{"kind/namespaces//west": {"tagged"}, "kind/namespaces//south": {"tagged"}}}}
	got := summarizeDashboardSignals(signals, 1, opts)
	if got.ItemsTotal != 2 || len(got.Items) != 1 || got.Total != len(signals) {
		t.Fatalf("filtered page=%v total=%d global=%d", got.Items, got.ItemsTotal, got.Total)
	}
	if ids := dashboardSignalFilterIDsByCategory(got.Filters, "namespace"); !reflect.DeepEqual(ids, []string{"namespace:east", "namespace:west"}) {
		t.Fatalf("namespace candidates: %v", ids)
	}
	for _, tc := range []struct {
		id, label string
		count     int
	}{{"namespace_favourite:all", "All", 1}, {"namespace_recent:all", "All", 1}, {"namespace:south", "south", 0}, {"open", "Open", 1}, {"acknowledged", "Acknowledged", 1}, {"tag:tagged", "tagged", 1}} {
		if !dashboardSignalFilterExists(got.Filters, tc.id, tc.label, tc.count) {
			t.Errorf("missing contextual %s count %d", tc.id, tc.count)
		}
	}
	opts.SignalsFilter += ",namespace:west,namespace:east"
	opts.SignalsOffset = 0
	opts.SignalsLimit = 10
	got = summarizeDashboardSignals(signals, 1, opts)
	if got.ItemsTotal != 2 || len(got.Items) != 2 || got.Items[0].Namespace == got.Items[1].Namespace {
		t.Fatalf("OR page: %+v", got.Items)
	}
}

func TestSummarizeDashboardSignalsCombinedDimensions(t *testing.T) {
	signals := []ClusterDashboardSignal{
		{Kind: "Pod", Name: "pod-a", Namespace: "a", SignalType: "restart", Severity: "high"},
		{Kind: "Job", Name: "job-b", Namespace: "b", SignalType: "failed", Severity: "high"},
		{Kind: "Job", Namespace: "a", SignalType: "failed", Severity: "low"},
		{Kind: "Service", Namespace: "b", SignalType: "failed", Severity: "high"},
		{Kind: "Pod", Namespace: "c", SignalType: "restart", Severity: "high"},
		{Kind: "Job", Namespace: "b", SignalType: "other", Severity: "high"},
	}
	opts := ClusterDashboardListOptions{SignalsFilter: "kind:Pod,kind:Job,high,namespace:a,namespace:b,signal:restart,signal:failed", SignalsCombined: true, SignalsOffset: 1, SignalsLimit: 1}
	got := summarizeDashboardSignals(signals, 1, opts)
	if got.ItemsTotal != 2 || len(got.Items) != 1 || (got.Items[0].Name != "pod-a" && got.Items[0].Name != "job-b") || !dashboardSignalFilterExists(got.Filters, "high", "High severity", 2) {
		t.Fatalf("unexpected filtered page or option count: %+v", got)
	}
	opts.SignalsCombined = false
	got = summarizeDashboardSignals(signals, 1, opts)
	if got.ItemsFilter != "kind:Pod" || got.ItemsTotal != 2 || got.Items[0].Kind != "Pod" {
		t.Fatalf("single mode should apply only first filter: %+v", got)
	}
}

func TestSummarizeDashboardSignalsSortsItemsByDiscoveryAndFreshness(t *testing.T) {
	signals := []ClusterDashboardSignal{
		{
			Kind:        "Job",
			Severity:    "high",
			Score:       95,
			Namespace:   "team-a",
			Name:        "older-job",
			FirstSeenAt: 100,
			LastSeenAt:  300,
		},
		{
			Kind:        "Job",
			Severity:    "high",
			Score:       90,
			Namespace:   "team-a",
			Name:        "newer-job",
			FirstSeenAt: 200,
			LastSeenAt:  200,
		},
		{
			Kind:        "Service",
			Severity:    "medium",
			Score:       70,
			Namespace:   "team-a",
			Name:        "fresh-service",
			FirstSeenAt: 150,
			LastSeenAt:  400,
		},
	}

	discovered := summarizeDashboardSignals(signals, 10, ClusterDashboardListOptions{
		SignalsSort:  "discovered_desc",
		SignalsLimit: 10,
	})
	if len(discovered.Items) != 3 || discovered.Items[0].Name != "newer-job" || discovered.Items[1].Name != "fresh-service" || discovered.Items[2].Name != "older-job" {
		t.Fatalf("unexpected discovered sort: %+v", discovered.Items)
	}

	freshness := summarizeDashboardSignals(signals, 10, ClusterDashboardListOptions{
		SignalsSort:  "last_seen_desc",
		SignalsLimit: 10,
	})
	if len(freshness.Items) != 3 || freshness.Items[0].Name != "fresh-service" || freshness.Items[1].Name != "older-job" || freshness.Items[2].Name != "newer-job" {
		t.Fatalf("unexpected freshness sort: %+v", freshness.Items)
	}
	if freshness.Top[0].Kind != "Job" {
		t.Fatalf("top priority ordering should stay severity/priority based, got %+v", freshness.Top)
	}
}

func TestSummarizeDashboardSignalsFiltersNewest(t *testing.T) {
	signals := []ClusterDashboardSignal{
		{Kind: "Job", Severity: "high", Score: 95, Namespace: "team-a", Name: "old-job", FirstSeenAt: 100},
		{Kind: "Job", Severity: "high", Score: 90, Namespace: "team-a", Name: "new-job", FirstSeenAt: 300},
		{Kind: "Service", Severity: "medium", Score: 70, Namespace: "team-a", Name: "middle-service", FirstSeenAt: 200},
	}

	summary := summarizeDashboardSignals(signals, 10, ClusterDashboardListOptions{
		SignalsFilter:     "newest",
		SignalsLimit:      10,
		NewestSignalLimit: 2,
	})
	if summary.ItemsTotal != 2 || len(summary.Items) != 2 || summary.Items[0].Name != "new-job" || summary.Items[1].Name != "middle-service" {
		t.Fatalf("expected newest capped by first-seen timestamp, got %+v", summary.Items)
	}
	if !dashboardSignalFilterExists(summary.Filters, "newest", "Newest", 2) {
		t.Fatalf("expected newest priority filter count, got %+v", summary.Filters)
	}

	combined := summarizeDashboardSignals(signals, 10, ClusterDashboardListOptions{
		SignalsFilter:     "newest,high",
		SignalsCombined:   true,
		SignalsLimit:      10,
		NewestSignalLimit: 1,
	})
	if combined.ItemsTotal != 1 || len(combined.Items) != 1 || combined.Items[0].Name != "new-job" {
		t.Fatalf("expected newest high signal only, got %+v", combined.Items)
	}
}

func TestDetectDashboardSignals_NodeBoundPVCPVSignals(t *testing.T) {
	ns := "team-a"
	items := detectDashboardSignals(time.Now().UTC(), ns, dashboardSnapshotSet{
		pvcs: PVCsSnapshot{Items: []dto.PersistentVolumeClaimDTO{{
			Name:             "data",
			Namespace:        ns,
			Phase:            "Bound",
			StorageClassName: "fast",
			VolumeName:       "pv-data",
		}}},
		pvcsOK: true,
		pvs: PersistentVolumesSnapshot{Items: []dto.PersistentVolumeDTO{{
			Name:             "pv-data",
			Phase:            "Bound",
			StorageClassName: "fast",
			VolumeSourceType: "Local",
			NodeAffinity:     []string{"node-a"},
			ClaimRef:         ns + "/data",
		}}},
		pvsOK: true,
	})

	var pvcSignal, pvSignal *ClusterDashboardSignal
	for i := range items {
		switch items[i].SignalType {
		case "pvc_node_bound_storage":
			pvcSignal = &items[i]
		case "pv_node_bound_storage":
			pvSignal = &items[i]
		}
	}
	if pvcSignal == nil || pvcSignal.Severity != "medium" || !strings.Contains(pvcSignal.CalculatedData, "node-a") {
		t.Fatalf("expected medium PVC node-bound signal with node evidence, got %+v from %+v", pvcSignal, items)
	}
	if pvSignal == nil || pvSignal.Scope != "cluster" || pvSignal.Namespace != "" || pvSignal.Severity != "medium" {
		t.Fatalf("expected medium cluster PV node-bound signal, got %+v from %+v", pvSignal, items)
	}
}

func TestDetectDashboardSignals_NodeLocalStorageClassWithoutPVCache(t *testing.T) {
	ns := "team-a"
	items := detectDashboardSignals(time.Now().UTC(), ns, dashboardSnapshotSet{
		pvcs: PVCsSnapshot{Items: []dto.PersistentVolumeClaimDTO{{
			Name:             "data",
			Namespace:        ns,
			Phase:            "Bound",
			StorageClassName: "local-path",
		}}},
		pvcsOK: true,
	})
	if len(items) != 1 || items[0].SignalType != "pvc_node_bound_storage" || items[0].Severity != "medium" {
		t.Fatalf("expected medium PVC node-local storage-class signal, got %+v", items)
	}
}

func TestSummarizeDashboardSignalsFiltersBySignalType(t *testing.T) {
	summary := summarizeDashboardSignals([]ClusterDashboardSignal{
		dashboardSignalItem("empty_configmap", "ConfigMap", "team-a", "empty-cm", "low", 35, "ConfigMap has no data keys.", "high", "configmaps"),
		dashboardSignalItem("empty_secret", "Secret", "team-a", "empty-secret", "low", 35, "Secret has no data keys.", "high", "secrets"),
	}, 10, ClusterDashboardListOptions{SignalsFilter: "empty_secret", SignalsLimit: 10})

	if summary.ItemsTotal != 1 || len(summary.Items) != 1 || summary.Items[0].SignalType != "empty_secret" {
		t.Fatalf("expected signal-type filtered secret signal, got %+v", summary)
	}
	if !dashboardSignalFilterExists(summary.Filters, "signal:empty_secret", "Empty Secret", 1) {
		t.Fatalf("expected empty-secret filter in %+v", summary.Filters)
	}
}

func TestSummarizeDashboardSignalsCountsBySignalType(t *testing.T) {
	summary := summarizeDashboardSignals([]ClusterDashboardSignal{
		dashboardSignalItem("pvc_needs_attention", "PersistentVolumeClaim", "team-a", "data", "medium", 63, "Potentially unused wording should not decide this bucket.", "medium", "persistentvolumeclaims"),
		dashboardSignalItem("potentially_unused_pvc", "PersistentVolumeClaim", "team-a", "archive", "low", 30, "No magic wording required.", "low", "persistentvolumeclaims"),
		dashboardSignalItem("long_running_job", "Job", "team-a", "slow", "medium", 62, "Job has been running for more than 6 hours.", "medium", "jobs"),
		dashboardSignalItem("cronjob_no_recent_success", "CronJob", "team-a", "nightly", "medium", 60, "CronJob has no successful run recorded after more than 24 hours.", "medium", "cronjobs"),
	}, 10, ClusterDashboardListOptions{SignalsLimit: 10})

	if summary.PVCWarnings != 1 || summary.PotentiallyUnusedPVCs != 1 {
		t.Fatalf("PVC counters should use signal type, got %+v", summary)
	}
	if summary.AbnormalJobs != 1 || summary.AbnormalCronJobs != 1 {
		t.Fatalf("job counters should include signal-type variants, got %+v", summary)
	}
}

func TestDashboardSignalFiltersSortEachGroupBySeverity(t *testing.T) {
	summary := summarizeDashboardSignals([]ClusterDashboardSignal{
		dashboardSignalItem("empty_configmap", "ConfigMap", "team-a", "empty-cm", "low", 35, "ConfigMap has no data keys.", "high", "configmaps"),
		dashboardSignalItem("service_no_ready_endpoints", "Service", "team-b", "api", "medium", 70, "Service has no ready endpoints.", "medium", "services"),
		dashboardSignalItem("abnormal_job", "Job", "team-c", "migrate", "high", 95, "Job failed recently.", "high", "jobs"),
		dashboardSignalItem("empty_secret", "Secret", "team-a", "empty-secret", "low", 35, "Secret has no data keys.", "high", "secrets"),
	}, 10, ClusterDashboardListOptions{SignalsLimit: 10})

	if got := dashboardSignalFilterIDsByCategory(summary.Filters, "kind"); !dashboardStringSliceEqual(got, []string{"kind:Job", "kind:Service", "kind:ConfigMap", "kind:Secret"}) {
		t.Fatalf("kind filters not sorted by severity: %v", got)
	}
	if got := dashboardSignalFilterIDsByCategory(summary.Filters, "signal_type"); !dashboardStringSliceEqual(got, []string{"signal:abnormal_job", "signal:service_no_ready_endpoints", "signal:empty_configmap", "signal:empty_secret"}) {
		t.Fatalf("signal-type filters not sorted by severity: %v", got)
	}
	if got := dashboardSignalFilterIDsByCategory(summary.Filters, "namespace"); !dashboardStringSliceEqual(got, []string{"namespace:team-c", "namespace:team-b", "namespace:team-a"}) {
		t.Fatalf("namespace filters not sorted by severity: %v", got)
	}
}

func TestDashboardSignalFiltersIncludeRequestedNamespaceGroups(t *testing.T) {
	summary := summarizeDashboardSignals([]ClusterDashboardSignal{
		dashboardSignalItem("empty_configmap", "ConfigMap", "team-a", "empty-cm", "low", 35, "ConfigMap has no data keys.", "high", "configmaps"),
		dashboardSignalItem("service_no_ready_endpoints", "Service", "team-b", "api", "medium", 70, "Service has no ready endpoints.", "medium", "services"),
	}, 10, ClusterDashboardListOptions{
		SignalsLimit:               10,
		SignalsFavouriteNamespaces: []string{"team-b", "team-z"},
		SignalsRecentNamespaces:    []string{"team-a"},
	})

	if got := dashboardSignalFilterIDsByCategory(summary.Filters, "namespace_favourite"); !dashboardStringSliceEqual(got, []string{"namespace_favourite:all", "namespace:team-b", "namespace:team-z"}) {
		t.Fatalf("favourite namespace filters should follow requested order: %v", got)
	}
	if got := dashboardSignalFilterIDsByCategory(summary.Filters, "namespace_recent"); !dashboardStringSliceEqual(got, []string{"namespace_recent:all", "namespace:team-a"}) {
		t.Fatalf("recent namespace filters should follow requested order: %v", got)
	}
	if !dashboardSignalFilterExists(summary.Filters, "namespace_favourite:all", "All", 1) {
		t.Fatalf("expected all-favourites namespace filter in %+v", summary.Filters)
	}
	if !dashboardSignalFilterExists(summary.Filters, "namespace_recent:all", "All", 1) {
		t.Fatalf("expected all-recent namespace filter in %+v", summary.Filters)
	}
	if !dashboardSignalFilterExists(summary.Filters, "namespace:team-b", "team-b", 1) {
		t.Fatalf("expected counted favourite namespace filter in %+v", summary.Filters)
	}
	if !dashboardSignalFilterExists(summary.Filters, "namespace:team-z", "team-z", 0) {
		t.Fatalf("expected zero-count favourite namespace filter in %+v", summary.Filters)
	}
}

func TestSummarizeDashboardSignalsFiltersByNamespaceGroups(t *testing.T) {
	summary := summarizeDashboardSignals([]ClusterDashboardSignal{
		dashboardSignalItem("abnormal_job", "Job", "team-a", "migrate", "high", 95, "Job failed recently.", "high", "jobs"),
		dashboardSignalItem("service_no_ready_endpoints", "Service", "team-b", "api", "medium", 70, "Service has no ready endpoints.", "medium", "services"),
		dashboardSignalItem("empty_configmap", "ConfigMap", "team-c", "empty-cm", "low", 35, "ConfigMap has no data keys.", "high", "configmaps"),
	}, 10, ClusterDashboardListOptions{
		SignalsFilter:              "high,namespace_favourite:all",
		SignalsCombined:            true,
		SignalsLimit:               10,
		SignalsFavouriteNamespaces: []string{"team-a", "team-b"},
		SignalsRecentNamespaces:    []string{"team-c"},
	})

	if summary.ItemsTotal != 1 || len(summary.Items) != 1 || summary.Items[0].Namespace != "team-a" {
		t.Fatalf("expected high favourite namespace signals only, got %+v", summary.Items)
	}

	recent := summarizeDashboardSignals([]ClusterDashboardSignal{
		dashboardSignalItem("abnormal_job", "Job", "team-a", "migrate", "high", 95, "Job failed recently.", "high", "jobs"),
		dashboardSignalItem("service_no_ready_endpoints", "Service", "team-b", "api", "medium", 70, "Service has no ready endpoints.", "medium", "services"),
		dashboardSignalItem("empty_configmap", "ConfigMap", "team-c", "empty-cm", "low", 35, "ConfigMap has no data keys.", "high", "configmaps"),
	}, 10, ClusterDashboardListOptions{
		SignalsFilter:              "namespace_recent:all",
		SignalsCombined:            true,
		SignalsLimit:               10,
		SignalsFavouriteNamespaces: []string{"team-a", "team-b"},
		SignalsRecentNamespaces:    []string{"team-c"},
	})
	if recent.ItemsTotal != 1 || len(recent.Items) != 1 || recent.Items[0].Namespace != "team-c" {
		t.Fatalf("expected recent namespace signals only, got %+v", recent.Items)
	}
}

func TestDashboardPodRestartSignalUsesSignalShape(t *testing.T) {
	item := dashboardPodRestartSignal("team-a", dto.PodListItemDTO{Name: "api-0", Restarts: 10, AgeSec: int64((48 * time.Hour).Seconds())}, 5)
	summary := summarizeDashboardSignals([]ClusterDashboardSignal{item}, 10, ClusterDashboardListOptions{SignalsFilter: "signal:pod_restarts", SignalsLimit: 10})

	if summary.PodRestartSignals != 1 || summary.ItemsTotal != 1 || len(summary.Items) != 1 {
		t.Fatalf("expected pod restart signal count and filter, got %+v", summary)
	}
	got := summary.Items[0]
	if got.SignalType != "pod_restarts" || got.ResourceKind != "Pod" || got.ResourceName != "api-0" {
		t.Fatalf("pod restart identity missing: %+v", got)
	}
	if got.ActualData != "10 restarts · age 2.0d" || got.CalculatedData != "restart count is at least 5 (rate 5.0/day)" {
		t.Fatalf("pod restart signal data mismatch: %+v", got)
	}
	if !dashboardSignalFilterExists(summary.Filters, "signal:pod_restarts", "Pod restarts", 1) {
		t.Fatalf("expected pod restart filter in %+v", summary.Filters)
	}
	if !dashboardSignalFilterExists(summary.Filters, "kind:Pod", "Pod", 1) {
		t.Fatalf("expected pod kind filter in %+v", summary.Filters)
	}
	if !dashboardSignalFilterExists(summary.Filters, "namespace:team-a", "team-a", 1) {
		t.Fatalf("expected namespace filter in %+v", summary.Filters)
	}
}

func TestDashboardResourceQuotaSignalUsesEntryData(t *testing.T) {
	ratio := 0.825
	items := detectDashboardSignals(time.Now(), "team-a", dashboardSnapshotSet{
		resourceQuotas: ResourceQuotasSnapshot{Items: []dto.ResourceQuotaDTO{{
			Name:      "rq",
			Namespace: "team-a",
			Entries:   []dto.ResourceQuotaEntryDTO{{Key: "pods", Used: "33", Hard: "40", Ratio: &ratio}},
		}}},
		quotasOK: true,
	})

	if len(items) != 1 {
		t.Fatalf("expected one quota signal, got %+v", items)
	}
	got := items[0]
	if got.SignalType != "resource_quota_pressure" || got.Severity != "medium" {
		t.Fatalf("quota signal identity mismatch: %+v", got)
	}
	if got.ActualData != "pods: 33 / 40" || got.CalculatedData != "82% of hard limit" {
		t.Fatalf("quota signal data mismatch: %+v", got)
	}
}

func TestDashboardSignalDefinitionRegistryPreservesKnownMetadata(t *testing.T) {
	secret := dashboardSignalDefinitionForType("empty_secret")
	if secret.Type != "empty_secret" || secret.Label != "Empty Secrets" || secret.FilterLabel != "Empty Secret" {
		t.Fatalf("secret signal identity mismatch: %+v", secret)
	}
	if secret.ActualData != "0 data keys" || secret.CalculatedData != "" {
		t.Fatalf("secret signal data mismatch: %+v", secret)
	}
	if secret.LikelyCause == "" || secret.SuggestedAction == "" {
		t.Fatalf("secret signal advice missing: %+v", secret)
	}

	longRunningJob := dashboardSignalDefinitionForType("long_running_job")
	if longRunningJob.Type != "long_running_job" || longRunningJob.CalculatedData != "running for longer than configured duration" {
		t.Fatalf("long-running job signal mismatch: %+v", longRunningJob)
	}

	if dashboardSignalDefinitionForType("pod_restarts").Priority != 0 {
		t.Fatalf("pod restart priority should come from the registry")
	}
	unknown := dashboardSignalDefinitionForType("unknown_signal")
	if unknown.Label != "unknown_signal" || unknown.Priority != 10 {
		t.Fatalf("unknown signal fallback mismatch: %+v", unknown)
	}
}

func TestDashboardSignalPresentationLabelsStaySeparateFromCanonicalIdentity(t *testing.T) {
	signalLabels := map[string]string{
		"service_no_ready_endpoints":             "No ready endpoints",
		"role_permission_surface":                "Broad/empty Role rules",
		"rolebinding_subject_surface":            "Broad/empty binding subjects",
		"deployment_unavailable":                 "Deployment unavailable",
		"statefulset_missing_template_reference": "StatefulSet missing refs",
	}
	for signalType, want := range signalLabels {
		if got := dashboardSignalTypeLabel(signalType); got != want {
			t.Errorf("dashboardSignalTypeLabel(%q) = %q, want %q", signalType, got, want)
		}
	}

	kindLabels := map[string]string{
		"HorizontalPodAutoscaler": "HPA",
		"PersistentVolumeClaim":   "PVC",
		"PersistentVolume":        "PV",
		"ServiceAccount":          "SA",
		"RoleBinding":             "RoleBinding",
	}
	for kind, want := range kindLabels {
		if got := dashboardSignalKindLabel(kind); got != want {
			t.Errorf("dashboardSignalKindLabel(%q) = %q, want %q", kind, got, want)
		}
	}

	item := dashboardSignalItem("pvc_needs_attention", "PersistentVolumeClaim", "team-a", "data", "medium", 60, "PVC needs attention.", "medium", "persistentvolumeclaims")
	if item.Kind != "PersistentVolumeClaim" || item.KindLabel != "PVC" {
		t.Fatalf("canonical and presentation kinds diverged: %+v", item)
	}
	summary := summarizeDashboardSignals([]ClusterDashboardSignal{item}, 10, ClusterDashboardListOptions{SignalsLimit: 10})
	if !dashboardSignalFilterExists(summary.Filters, "kind:PersistentVolumeClaim", "PVC", 1) {
		t.Fatalf("expected compact PVC kind filter without changing its ID: %+v", summary.Filters)
	}
	if !dashboardSignalFilterExists(summary.Filters, "signal:pvc_needs_attention", "PVC health issue", 1) {
		t.Fatalf("expected compact signal filter: %+v", summary.Filters)
	}
}

func TestDashboardSignalDefinitionsHaveFilterLabels(t *testing.T) {
	for signalType, def := range dashboardSignalDefinitions {
		if def.FilterLabel == "" {
			t.Errorf("signal definition %q has no filter label", signalType)
		}
	}
}

func TestDashboardSignalDetectorRegistryHasDefinitions(t *testing.T) {
	seen := map[string]bool{}
	for _, detector := range dashboardSignalDetectors {
		if detector.Type == "" || detector.Detect == nil {
			t.Fatalf("invalid detector entry: %+v", detector)
		}
		for _, signalType := range append([]string{detector.Type}, detector.AdditionalTypes...) {
			if signalType == "" || seen[signalType] {
				t.Fatalf("duplicate or empty detector signal type %q in %+v", signalType, detector)
			}
			seen[signalType] = true
			def := dashboardSignalDefinitionForType(signalType)
			if def.Type != signalType || def.Label == "" {
				t.Fatalf("detector signal type %q missing signal definition: %+v", signalType, def)
			}
			if def.SummaryCounter == "" {
				t.Fatalf("detector signal type %q missing summary counter: %+v", signalType, def)
			}
		}
	}
}

func TestDashboardSignalDetectorRegistryProducesExplicitTypes(t *testing.T) {
	ratio := 0.91
	now := time.Now().UTC()
	items := detectDashboardSignals(now, "team-a", dashboardSnapshotSet{
		pods:   PodsSnapshot{Items: []dto.PodListItemDTO{{Name: "api-0", Restarts: 8, AgeSec: int64((48 * time.Hour).Seconds())}}},
		podsOK: true,
		jobs: JobsSnapshot{Items: []dto.JobDTO{
			{Name: "failed", Namespace: "team-a", Status: "Failed", Failed: 1},
			{Name: "running", Namespace: "team-a", Status: "Running", AgeSec: int64((7 * time.Hour).Seconds())},
		}},
		jobsOK: true,
		resourceQuotas: ResourceQuotasSnapshot{Items: []dto.ResourceQuotaDTO{{
			Name:      "rq",
			Namespace: "team-a",
			Entries:   []dto.ResourceQuotaEntryDTO{{Key: "pods", Used: "91", Hard: "100", Ratio: &ratio}},
		}}},
		quotasOK: true,
	})

	want := map[string]bool{
		"pod_restarts":            false,
		"abnormal_job":            false,
		"long_running_job":        false,
		"resource_quota_pressure": false,
	}
	for _, item := range items {
		if _, ok := want[item.SignalType]; ok {
			want[item.SignalType] = true
		}
	}
	for signalType, found := range want {
		if !found {
			t.Fatalf("expected detector output for %q in %+v", signalType, items)
		}
	}
}

func TestDashboardSignalStoreIndexesMultipleSignalsPerResource(t *testing.T) {
	store := newDashboardSignalStore()
	store.Add(
		dashboardSignalItem("pvc_needs_attention", "PersistentVolumeClaim", "team-a", "data", "medium", 63, "PVC needs attention.", "medium", "persistentvolumeclaims"),
		dashboardSignalItem("potentially_unused_pvc", "PersistentVolumeClaim", "team-a", "data", "low", 30, "PVC may be unused.", "low", "persistentvolumeclaims"),
		dashboardSignalItem("empty_secret", "Secret", "team-a", "token", "low", 35, "Secret has no data keys.", "high", "secrets"),
	)

	items := store.SignalsForResource("PersistentVolumeClaim", "data", "namespace", "team-a")
	if len(items) != 2 {
		t.Fatalf("expected two PVC signals from resource index, got %+v", items)
	}
	if items[0].SignalType != "pvc_needs_attention" || items[1].SignalType != "potentially_unused_pvc" {
		t.Fatalf("unexpected indexed PVC signals: %+v", items)
	}
	if got := store.SignalsForResource("Secret", "token", "namespace", "team-a"); len(got) != 1 || got[0].SignalType != "empty_secret" {
		t.Fatalf("expected one indexed secret signal, got %+v", got)
	}
	groups := store.ResourceSignals()
	if len(groups) != 2 {
		t.Fatalf("expected two resource signal groups, got %+v", groups)
	}
	if groups[0].ResourceKind != "PersistentVolumeClaim" || groups[0].ResourceName != "data" || len(groups[0].Signals) != 2 {
		t.Fatalf("unexpected first resource signal group: %+v", groups)
	}
}

func TestDashboardSignalStoreSummaryDoesNotMutateInsertionOrder(t *testing.T) {
	store := newDashboardSignalStore()
	store.Add(
		dashboardSignalItem("empty_secret", "Secret", "team-a", "token", "low", 35, "Secret has no data keys.", "high", "secrets"),
		dashboardSignalItem("abnormal_job", "Job", "team-a", "migrate", "high", 90, "Job failed.", "high", "jobs"),
	)

	summary := store.Summary(10, ClusterDashboardListOptions{SignalsLimit: 10})
	if len(summary.Top) != 2 || summary.Top[0].SignalType != "abnormal_job" {
		t.Fatalf("expected sorted summary from signal store, got %+v", summary.Top)
	}
	items := store.Items()
	if len(items) != 2 || items[0].SignalType != "empty_secret" || items[1].SignalType != "abnormal_job" {
		t.Fatalf("summary should not mutate signal-store insertion order, got %+v", items)
	}
}

func dashboardSignalFilterExists(filters []ClusterDashboardSignalFilter, id, label string, count int) bool {
	for _, filter := range filters {
		if filter.ID == id && filter.Label == label && filter.Count == count {
			return true
		}
	}
	return false
}

func dashboardSignalFilterIDsByCategory(filters []ClusterDashboardSignalFilter, category string) []string {
	var ids []string
	for _, filter := range filters {
		if filter.Category == category {
			ids = append(ids, filter.ID)
		}
	}
	return ids
}

func dashboardStringSliceEqual(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func TestEmptyLookingNamespaceIgnoresKubeRootCAConfigMap(t *testing.T) {
	if !isEmptyLookingNamespace(dashboardSnapshotSet{
		pods:         PodsSnapshot{Items: nil},
		podsOK:       true,
		deps:         DeploymentsSnapshot{Items: nil},
		depsOK:       true,
		ds:           DaemonSetsSnapshot{Items: nil},
		dsOK:         true,
		sts:          StatefulSetsSnapshot{Items: nil},
		stsOK:        true,
		rs:           ReplicaSetsSnapshot{Items: nil},
		rsOK:         true,
		jobs:         JobsSnapshot{Items: nil},
		jobsOK:       true,
		cjs:          CronJobsSnapshot{Items: nil},
		cjsOK:        true,
		svcs:         ServicesSnapshot{Items: nil},
		svcsOK:       true,
		ings:         IngressesSnapshot{Items: nil},
		ingsOK:       true,
		pvcs:         PVCsSnapshot{Items: nil},
		pvcsOK:       true,
		cms:          ConfigMapsSnapshot{Items: []dto.ConfigMapDTO{{Name: "kube-root-ca.crt", Namespace: "empty"}}},
		cmsOK:        true,
		secs:         SecretsSnapshot{Items: nil},
		secsOK:       true,
		helmReleases: HelmReleasesSnapshot{Items: nil},
		helmOK:       true,
	}) {
		t.Fatal("expected auto-created kube-root-ca.crt to be ignored for empty namespace heuristic")
	}
}

func TestEmptyLookingNamespaceIgnoresSupportivePolicyResources(t *testing.T) {
	if !isEmptyLookingNamespace(dashboardSnapshotSet{
		pods:           PodsSnapshot{Items: nil},
		podsOK:         true,
		deps:           DeploymentsSnapshot{Items: nil},
		depsOK:         true,
		ds:             DaemonSetsSnapshot{Items: nil},
		dsOK:           true,
		sts:            StatefulSetsSnapshot{Items: nil},
		stsOK:          true,
		rs:             ReplicaSetsSnapshot{Items: nil},
		rsOK:           true,
		jobs:           JobsSnapshot{Items: nil},
		jobsOK:         true,
		cjs:            CronJobsSnapshot{Items: nil},
		cjsOK:          true,
		svcs:           ServicesSnapshot{Items: nil},
		svcsOK:         true,
		ings:           IngressesSnapshot{Items: nil},
		ingsOK:         true,
		pvcs:           PVCsSnapshot{Items: nil},
		pvcsOK:         true,
		cms:            ConfigMapsSnapshot{Items: []dto.ConfigMapDTO{{Name: "kube-root-ca.crt", Namespace: "empty"}}},
		cmsOK:          true,
		secs:           SecretsSnapshot{Items: nil},
		secsOK:         true,
		helmReleases:   HelmReleasesSnapshot{Items: nil},
		helmOK:         true,
		resourceQuotas: ResourceQuotasSnapshot{Items: []dto.ResourceQuotaDTO{{Name: "rq", Namespace: "empty"}}},
		quotasOK:       true,
		limitRanges:    LimitRangesSnapshot{Items: []dto.LimitRangeDTO{{Name: "limits", Namespace: "empty"}}},
		limitRangesOK:  true,
	}) {
		t.Fatal("expected quotas/limits to be ignored for empty namespace heuristic")
	}
}

func TestBuildDashboardCoverageIncludesSweepTargets(t *testing.T) {
	dm := NewManager(ManagerConfig{})
	mm := dm.(*manager)
	cluster := "ctx-sweep"
	mm.nsEnrich.byCluster[cluster] = &nsEnrichSession{
		workNames:  []string{"focused"},
		sweepNames: []string{"cold"},
		merged: map[string]dto.NamespaceListItemDTO{
			"focused": {Name: "focused", RowEnriched: true},
			"cold":    {Name: "cold", RowEnriched: true},
		},
		detailDone:  2,
		relatedDone: 2,
	}

	cov := mm.buildDashboardCoverage(cluster, []string{"cold", "focused", "other"}, 3)
	if cov.EnrichmentTargets != 2 {
		t.Fatalf("targets: got %d, want 2", cov.EnrichmentTargets)
	}
	if cov.AwaitingRelatedRowProjection != 2 {
		t.Fatalf("awaiting: got %d, want 2", cov.AwaitingRelatedRowProjection)
	}
	if cov.ListOnlyNamespaces != 3 {
		t.Fatalf("list-only: got %d, want 3", cov.ListOnlyNamespaces)
	}
}

func TestBuildDashboardCoverageCountsCachedRowProjectionNamespaces(t *testing.T) {
	dm := NewManager(ManagerConfig{})
	mm := dm.(*manager)
	cluster := "ctx-cached-rows"
	planeAny, _ := mm.PlaneForCluster(t.Context(), cluster)
	plane := planeAny.(*clusterPlane)
	setNamespacedSnapshot(&plane.podsStore, "focused", PodsSnapshot{
		Meta:  SnapshotMetadata{ObservedAt: time.Now().UTC()},
		Items: []dto.PodListItemDTO{{Name: "pod", Namespace: "focused"}},
	})
	mm.nsEnrich.byCluster[cluster] = &nsEnrichSession{
		workNames:  []string{"focused"},
		sweepNames: []string{"cold"},
		merged:     map[string]dto.NamespaceListItemDTO{},
		detailDone: 1,
	}

	cov := mm.buildDashboardCoverage(cluster, []string{"cold", "focused", "other"}, 3)
	if cov.RelatedEnrichedNamespaces != 1 || cov.RowProjectionCachedNamespaces != 1 {
		t.Fatalf("cached row projection counts: %+v", cov)
	}
	if cov.AwaitingRelatedRowProjection != 1 {
		t.Fatalf("awaiting: got %d, want 1", cov.AwaitingRelatedRowProjection)
	}
	if cov.ListOnlyNamespaces != 2 {
		t.Fatalf("list-only: got %d, want 2", cov.ListOnlyNamespaces)
	}
}
