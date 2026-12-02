package dto

type NamespaceListItemDTO struct {
	ResourceRelationshipCarrier `json:"-"`
	Name                        string            `json:"name"`
	UID                         string            `json:"uid,omitempty"`
	Labels                      map[string]string `json:"-"`
	Annotations                 map[string]string `json:"-"`
	Phase                       string            `json:"phase"`
	AgeSec                      int64             `json:"ageSec"`
	HasUnhealthyConditions      bool              `json:"hasUnhealthyConditions"`
	// Row projection (namespaces list, Stage 5C): compact metrics from dataplane pods+deployments
	// snapshots per namespace. When RowEnriched is false, counts/signals below are unset (zero/false).
	RowEnriched        bool    `json:"rowEnriched,omitempty"`
	SummaryState       string  `json:"summaryState,omitempty"` // ok | empty | denied | partial_proxy | degraded (dataplane coarse family)
	PodCount           int     `json:"podCount,omitempty"`
	DeploymentCount    int     `json:"deploymentCount,omitempty"`
	ListSignalSeverity string  `json:"listSignalSeverity,omitempty"`
	ListSignalCount    int     `json:"listSignalCount,omitempty"`
	ResourceQuotaCount int     `json:"resourceQuotaCount,omitempty"`
	LimitRangeCount    int     `json:"limitRangeCount,omitempty"`
	QuotaWarning       bool    `json:"quotaWarning,omitempty"`
	QuotaCritical      bool    `json:"quotaCritical,omitempty"`
	QuotaMaxRatio      float64 `json:"quotaMaxRatio,omitempty"`
}

// NamespaceListRowProjectionMetaDTO describes progressive row enrichment on GET /api/namespaces.
type NamespaceListRowProjectionMetaDTO struct {
	EnrichedRows int    `json:"enrichedRows"`
	TotalRows    int    `json:"totalRows"`
	Cap          int    `json:"cap"` // 0 means no cap (full cluster processed in background).
	Note         string `json:"note,omitempty"`
	// Revision identifies the background enrichment job; poll GET /api/namespaces/enrichment?revision=…
	Revision uint64 `json:"revision,omitempty"`
	// Loading is true while background stages may still run.
	Loading bool `json:"loading,omitempty"`
	// Stage is list (HTTP response) | detail | related | complete (terminal for this revision).
	Stage string `json:"stage,omitempty"`
	// DetailRows counts namespaces that finished stage 2 (live GET).
	DetailRows int `json:"detailRows,omitempty"`
	// RelatedRows counts namespaces that finished stage 3 (pods/deployments snapshots).
	RelatedRows int `json:"relatedRows,omitempty"`
}

type NamespaceDetailsDTO struct {
	Summary    NamespaceSummaryDTO     `json:"summary"`
	Metadata   NamespaceMetadataDTO    `json:"metadata"`
	Conditions []NamespaceConditionDTO `json:"conditions"`
	YAML       string                  `json:"yaml"`
}

type NamespaceInsightsDTO struct {
	Summary               NamespaceSummaryResourcesDTO  `json:"summary"`
	Signals               []NamespaceInsightSignalDTO   `json:"signals,omitempty"`
	ResourceSignals       []NamespaceResourceSignalsDTO `json:"resourceSignals,omitempty"`
	SuppressedSignalCount int                           `json:"suppressedSignalCount,omitempty"`
	SuppressedSignals     []NamespaceInsightSignalDTO   `json:"suppressedSignals,omitempty"`
	ResourceQuotas        []ResourceQuotaDTO            `json:"resourceQuotas,omitempty"`
	LimitRanges           []LimitRangeDTO               `json:"limitRanges,omitempty"`
	// ResourceUsage is populated from a cached pod metrics snapshot when
	// metrics.k8s.io is installed and list-allowed. Missing or unavailable
	// metrics leave this field nil so the UI can hide the section cleanly.
	ResourceUsage *NamespaceResourceUsageDTO `json:"resourceUsage,omitempty"`
}

// NamespaceResourceUsageDTO rolls up point-in-time pod usage for a namespace.
// CPU is aggregated milliCPU; memory is aggregated bytes; Pods is the number
// of pods that contributed to the aggregate (pods missing from the metrics
// snapshot are excluded). ObservedAt records when the underlying snapshot
// was captured so the UI can show freshness.
type NamespaceResourceUsageDTO struct {
	CPUMilli    int64 `json:"cpuMilli"`
	MemoryBytes int64 `json:"memoryBytes"`
	Pods        int   `json:"pods"`
	ObservedAt  int64 `json:"observedAt,omitempty"`
}

type NamespaceSummaryDTO struct {
	Name      string `json:"name"`
	Phase     string `json:"phase"`
	CreatedAt int64  `json:"createdAt"`
	AgeSec    int64  `json:"ageSec"`
}

type NamespaceMetadataDTO struct {
	Labels      map[string]string `json:"labels,omitempty"`
	Annotations map[string]string `json:"annotations,omitempty"`
}

type NamespaceConditionDTO struct {
	Type               string `json:"type"`
	Status             string `json:"status"`
	Reason             string `json:"reason,omitempty"`
	Message            string `json:"message,omitempty"`
	LastTransitionTime int64  `json:"lastTransitionTime"`
}

type NamespaceSummaryResourcesDTO struct {
	Counts       NamespaceResourceCounts   `json:"counts"`
	PodHealth    NamespacePodHealth        `json:"podHealth"`
	DeployHealth NamespaceDeploymentHealth `json:"deploymentHealth"`
	Problematic  []ProblematicResource     `json:"problematic"`
	HelmReleases []NamespaceHelmRelease    `json:"helmReleases,omitempty"`
	// CustomResourceKinds is populated from the cached custom resource dataplane
	// snapshot when available. It is intentionally a by-kind breakdown rather
	// than a single global count so namespace inventory can stay actionable.
	CustomResourceKinds []NamespaceCustomResourceKind `json:"customResourceKinds,omitempty"`
	// WorkloadByKind rolls up coarse health from dataplane workload list snapshots (Stage 5C).
	WorkloadByKind *NamespaceWorkloadHealthRollupDTO `json:"workloadByKind,omitempty"`
	Meta           *NamespaceSummaryMetaDTO          `json:"meta,omitempty"`
}

// WorkloadKindHealthRollupDTO is a simple healthy / progressing / degraded partition per kind.
type WorkloadKindHealthRollupDTO struct {
	Total       int `json:"total"`
	Healthy     int `json:"healthy"`
	Progressing int `json:"progressing"`
	Degraded    int `json:"degraded"`
}

// NamespaceWorkloadHealthRollupDTO aggregates workload health for a namespace from list snapshots.
type NamespaceWorkloadHealthRollupDTO struct {
	Deployments  WorkloadKindHealthRollupDTO `json:"deployments"`
	DaemonSets   WorkloadKindHealthRollupDTO `json:"daemonSets"`
	StatefulSets WorkloadKindHealthRollupDTO `json:"statefulSets"`
	Jobs         WorkloadKindHealthRollupDTO `json:"jobs"`
	CronJobs     WorkloadKindHealthRollupDTO `json:"cronJobs"`
	ReplicaSets  WorkloadKindHealthRollupDTO `json:"replicaSets"`
}

type NamespaceResourceCounts struct {
	Pods            int `json:"pods"`
	Deployments     int `json:"deployments"`
	StatefulSets    int `json:"statefulSets"`
	DaemonSets      int `json:"daemonSets"`
	Jobs            int `json:"jobs"`
	CronJobs        int `json:"cronJobs"`
	HPAs            int `json:"horizontalPodAutoscalers"`
	Services        int `json:"services"`
	Ingresses       int `json:"ingresses"`
	NetworkPolicies int `json:"networkPolicies"`
	PVCs            int `json:"pvcs"`
	ConfigMaps      int `json:"configMaps"`
	Secrets         int `json:"secrets"`
	ServiceAccounts int `json:"serviceAccounts"`
	Roles           int `json:"roles"`
	RoleBindings    int `json:"roleBindings"`
	HelmReleases    int `json:"helmReleases"`
	CustomResources int `json:"customResources"`
	ResourceQuotas  int `json:"resourceQuotas"`
	LimitRanges     int `json:"limitRanges"`
}

type NamespacePodHealth struct {
	Running   int `json:"running"`
	Pending   int `json:"pending"`
	Failed    int `json:"failed"`
	Succeeded int `json:"succeeded"`
	Unknown   int `json:"unknown"`
}

type NamespaceDeploymentHealth struct {
	Healthy     int `json:"healthy"`
	Degraded    int `json:"degraded"`
	Progressing int `json:"progressing"`
}

type ProblematicResource struct {
	Kind     string `json:"kind"`
	Name     string `json:"name"`
	Reason   string `json:"reason"`
	Group    string `json:"group,omitempty"`
	Version  string `json:"version,omitempty"`
	Resource string `json:"resource,omitempty"`
}

type NamespaceHelmRelease struct {
	Name     string `json:"name"`
	Status   string `json:"status"`
	Revision int    `json:"revision"`
}

type NamespaceCustomResourceKind struct {
	Kind     string `json:"kind"`
	Group    string `json:"group,omitempty"`
	Version  string `json:"version,omitempty"`
	Resource string `json:"resource,omitempty"`
	Count    int    `json:"count"`
	Warnings int    `json:"warnings,omitempty"`
	Errors   int    `json:"errors,omitempty"`
}

// NamespaceSummaryMetaDTO describes projection metadata for the namespace summary.
type NamespaceSummaryMetaDTO struct {
	Freshness    string `json:"freshness"`
	Coverage     string `json:"coverage"`
	Degradation  string `json:"degradation"`
	Completeness string `json:"completeness"`
	// State is a coarse overall state for the current summary contract.
	// Stage 5A currently returns values like:
	// "ok", "empty", "denied", "partial_proxy", or "degraded".
	State string `json:"state"`
}

type NamespaceSignalSuppressionMetadataDTO struct {
	Mode      string `json:"mode"`
	ExpiresAt int64  `json:"expiresAt,omitempty"`
	Comment   string `json:"comment,omitempty"`
}

type NamespaceInsightSignalDTO struct {
	Kind             string                                 `json:"kind"`
	Namespace        string                                 `json:"namespace,omitempty"`
	Name             string                                 `json:"name,omitempty"`
	Severity         string                                 `json:"severity"`
	Score            int                                    `json:"score"`
	Reason           string                                 `json:"reason"`
	LikelyCause      string                                 `json:"likelyCause,omitempty"`
	SuggestedAction  string                                 `json:"suggestedAction,omitempty"`
	Confidence       string                                 `json:"confidence,omitempty"`
	Section          string                                 `json:"section,omitempty"`
	SignalType       string                                 `json:"signalType,omitempty"`
	ResourceKind     string                                 `json:"resourceKind,omitempty"`
	ResourceName     string                                 `json:"resourceName,omitempty"`
	Scope            string                                 `json:"scope,omitempty"`
	ScopeLocation    string                                 `json:"scopeLocation,omitempty"`
	ActualData       string                                 `json:"actualData,omitempty"`
	CalculatedData   string                                 `json:"calculatedData,omitempty"`
	FirstSeenAt      int64                                  `json:"firstSeenAt,omitempty"`
	LastSeenAt       int64                                  `json:"lastSeenAt,omitempty"`
	ObservedDays7d   int                                    `json:"observedDays7d,omitempty"`
	ObservedDays30d  int                                    `json:"observedDays30d,omitempty"`
	Recurring        bool                                   `json:"recurring,omitempty"`
	HistoryKey       string                                 `json:"historyKey,omitempty"`
	StateFingerprint string                                 `json:"stateFingerprint,omitempty"`
	Suppression      *NamespaceSignalSuppressionMetadataDTO `json:"suppression,omitempty"`
	Acknowledged     bool                                   `json:"acknowledged,omitempty"`
	AcknowledgedAt   int64                                  `json:"acknowledgedAt,omitempty"`
	AckComment       string                                 `json:"acknowledgementComment,omitempty"`
}

type NamespaceResourceSignalsDTO struct {
	ResourceKind  string                      `json:"resourceKind"`
	ResourceName  string                      `json:"resourceName"`
	Scope         string                      `json:"scope,omitempty"`
	ScopeLocation string                      `json:"scopeLocation,omitempty"`
	Signals       []NamespaceInsightSignalDTO `json:"signals,omitempty"`
}
