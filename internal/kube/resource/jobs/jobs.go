package jobs

import (
	"context"
	"time"

	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/korex-labs/kview/v5/internal/cluster"
	"github.com/korex-labs/kview/v5/internal/kube/dto"
	"github.com/korex-labs/kview/v5/internal/kube/resource/relationships"
)

func ListJobs(ctx context.Context, c *cluster.Clients, namespace string) ([]dto.JobDTO, error) {
	jobs, err := c.Clientset.BatchV1().Jobs(namespace).List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}

	return MapJobs(jobs.Items, time.Now()), nil
}

// MapJobs projects resource status only; optional evidence is supplied explicitly.
func MapJobs(items []batchv1.Job, now time.Time) []dto.JobDTO {
	out := make([]dto.JobDTO, 0, len(items))
	for _, job := range items {
		age := int64(0)
		if !job.CreationTimestamp.IsZero() {
			age = int64(now.Sub(job.CreationTimestamp.Time).Seconds())
		}
		carrier := relationships.Capture(&job, relationships.JobDescriptor)
		carrier = relationships.WithObjectReferences(carrier, relationships.PodSpecReferences(job.Namespace, "spec.template.spec", job.Spec.Template.Spec))

		status := JobStatus(&job)
		var runningSince int64
		if job.DeletionTimestamp == nil && job.Status.Active > 0 && status == "Running" {
			runningSince = TimeFrom(job.Status.StartTime)
		}
		out = append(out, dto.JobDTO{
			RunningSince: runningSince, FailedTerminal: status == "Failed",
			ResourceRelationshipCarrier: carrier,
			UID:                         string(job.UID),
			Name:                        job.Name,
			Namespace:                   job.Namespace,
			Labels:                      job.Labels,
			Annotations:                 job.Annotations,
			Active:                      job.Status.Active,
			Succeeded:                   job.Status.Succeeded,
			Failed:                      job.Status.Failed,
			DurationSec:                 JobDurationSec(&job),
			AgeSec:                      age,
			Status:                      status,
			SuccessfulTerminal:          jobHasCondition(&job, batchv1.JobComplete, corev1.ConditionTrue) && !jobHasCondition(&job, batchv1.JobFailed, corev1.ConditionTrue),
		})
	}

	return out
}

func JobStatus(job *batchv1.Job) string {
	if jobHasCondition(job, batchv1.JobFailed, corev1.ConditionTrue) {
		return "Failed"
	}
	if jobHasCondition(job, batchv1.JobComplete, corev1.ConditionTrue) {
		return "Complete"
	}
	if job.Spec.Completions != nil && job.Status.Succeeded >= *job.Spec.Completions && job.Status.Succeeded > 0 {
		return "Complete"
	}
	if job.Status.Active > 0 {
		return "Running"
	}
	if job.Status.Succeeded > 0 && job.Status.Failed == 0 {
		return "Complete"
	}
	return "Unknown"
}

func jobHasCondition(job *batchv1.Job, condType batchv1.JobConditionType, status corev1.ConditionStatus) bool {
	for _, cond := range job.Status.Conditions {
		if cond.Type == condType && cond.Status == status {
			return true
		}
	}
	return false
}

func JobDurationSec(job *batchv1.Job) int64 {
	start := TimeFrom(job.Status.StartTime)
	complete := TimeFrom(job.Status.CompletionTime)
	if start > 0 && complete > 0 && complete >= start {
		return complete - start
	}
	return 0
}

func TimeFrom(t *metav1.Time) int64 {
	if t == nil || t.IsZero() {
		return 0
	}
	return t.Unix()
}
