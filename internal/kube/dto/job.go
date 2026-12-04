package dto

import "encoding/json"

type JobDTO struct {
	FailedTerminal bool  `json:"failedTerminal,omitempty"`
	RunningSince   int64 `json:"-"`
	// SuccessfulTerminal is observed JobComplete=True, not an inferred display status.
	SuccessfulTerminal          bool   `json:"successfulTerminal,omitempty"`
	UID                         string `json:"uid,omitempty"`
	ResourceRelationshipCarrier `json:"-"`
	Name                        string            `json:"name"`
	Namespace                   string            `json:"namespace"`
	Labels                      map[string]string `json:"-"`
	Annotations                 map[string]string `json:"-"`
	Active                      int32             `json:"active"`
	Succeeded                   int32             `json:"succeeded"`
	Failed                      int32             `json:"failed"`
	DurationSec                 int64             `json:"durationSec,omitempty"`
	AgeSec                      int64             `json:"ageSec"`
	Status                      string            `json:"status"`
	HealthBucket                string            `json:"healthBucket,omitempty"` // healthy | progressing | degraded | unknown
	NeedsAttention              bool              `json:"needsAttention,omitempty"`
	ListStatus                  string            `json:"listStatus,omitempty"`
	ListSignalSeverity          string            `json:"listSignalSeverity,omitempty"` // high | medium | low | ok
	ListSignalCount             int               `json:"listSignalCount,omitempty"`
}

// Older persisted rows used Status="Failed" for any failed Pod attempt. The
// counter cannot distinguish terminal failure; wait for a fresh observation.
func (j *JobDTO) UnmarshalJSON(data []byte) error {
	type wire JobDTO
	var v wire
	if err := json.Unmarshal(data, &v); err != nil {
		return err
	}
	if v.Status == "Failed" && !v.FailedTerminal && v.Failed > 0 {
		switch {
		case v.SuccessfulTerminal:
			v.Status = "Complete"
		case v.Active > 0:
			v.Status = "Running"
		default:
			v.Status = "Unknown"
		}
	}
	*j = JobDTO(v)
	return nil
}

type JobDetailsDTO struct {
	Summary    JobSummaryDTO     `json:"summary"`
	Conditions []JobConditionDTO `json:"conditions"`
	Pods       []JobPodDTO       `json:"pods"`
	LinkedPods JobPodsSummaryDTO `json:"linkedPods"`
	Spec       JobSpecDTO        `json:"spec"`
	Metadata   JobMetadataDTO    `json:"metadata"`
	Selector   string            `json:"selector,omitempty"`
	YAML       string            `json:"yaml"`
}

type JobSummaryDTO struct {
	Name           string             `json:"name"`
	Namespace      string             `json:"namespace"`
	Owner          *OwnerReferenceDTO `json:"owner,omitempty"`
	Status         string             `json:"status"`
	Active         int32              `json:"active"`
	Succeeded      int32              `json:"succeeded"`
	Failed         int32              `json:"failed"`
	Completions    *int32             `json:"completions,omitempty"`
	Parallelism    *int32             `json:"parallelism,omitempty"`
	BackoffLimit   *int32             `json:"backoffLimit,omitempty"`
	StartTime      int64              `json:"startTime,omitempty"`
	CompletionTime int64              `json:"completionTime,omitempty"`
	DurationSec    int64              `json:"durationSec,omitempty"`
	AgeSec         int64              `json:"ageSec"`
}

type JobConditionDTO struct {
	Type               string `json:"type"`
	Status             string `json:"status"`
	Reason             string `json:"reason,omitempty"`
	Message            string `json:"message,omitempty"`
	LastTransitionTime int64  `json:"lastTransitionTime,omitempty"`
}

type JobPodDTO struct {
	Name     string `json:"name"`
	Phase    string `json:"phase"`
	Ready    string `json:"ready"`
	Restarts int32  `json:"restarts"`
	Node     string `json:"node,omitempty"`
	AgeSec   int64  `json:"ageSec"`
}

type JobPodsSummaryDTO struct {
	Total int32 `json:"total"`
	Ready int32 `json:"ready"`
}

type JobSpecDTO struct {
	PodTemplate       PodTemplateSummaryDTO  `json:"podTemplate"`
	Scheduling        JobSchedulingDTO       `json:"scheduling"`
	Volumes           []VolumeDTO            `json:"volumes,omitempty"`
	MissingReferences []MissingReferenceDTO  `json:"missingReferences,omitempty"`
	Metadata          JobTemplateMetadataDTO `json:"metadata"`
}

type JobSchedulingDTO struct {
	NodeSelector              map[string]string             `json:"nodeSelector,omitempty"`
	AffinitySummary           string                        `json:"affinitySummary,omitempty"`
	Tolerations               []TolerationDTO               `json:"tolerations,omitempty"`
	TopologySpreadConstraints []TopologySpreadConstraintDTO `json:"topologySpreadConstraints,omitempty"`
}

type JobTemplateMetadataDTO struct {
	Labels      map[string]string `json:"labels,omitempty"`
	Annotations map[string]string `json:"annotations,omitempty"`
}

type JobMetadataDTO struct {
	Labels      map[string]string `json:"labels,omitempty"`
	Annotations map[string]string `json:"annotations,omitempty"`
}
