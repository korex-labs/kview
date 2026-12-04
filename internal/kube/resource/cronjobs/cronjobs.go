package cronjobs

import (
	"context"
	"time"

	batchv1 "k8s.io/api/batch/v1"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/korex-labs/kview/v5/internal/cluster"
	"github.com/korex-labs/kview/v5/internal/kube/dto"
	kubeevents "github.com/korex-labs/kview/v5/internal/kube/resource/events"
	jobs "github.com/korex-labs/kview/v5/internal/kube/resource/jobs"
	"github.com/korex-labs/kview/v5/internal/kube/resource/relationships"
)

func ListCronJobs(ctx context.Context, c *cluster.Clients, namespace string) ([]dto.CronJobDTO, error) {
	cronJobs, err := c.Clientset.BatchV1().CronJobs(namespace).List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}

	latestEvents, _ := kubeevents.LatestEventsByObject(ctx, c, namespace, "CronJob")

	return MapCronJobs(cronJobs.Items, time.Now(), latestEvents), nil
}

// Forbid is a singleton concurrency policy. Refuse ambiguous or incomplete
// status.active identity rather than falling back to labels or names alone.
func forbiddenActiveJob(cj *batchv1.CronJob) (string, string) {
	if cj.Spec.ConcurrencyPolicy != batchv1.ForbidConcurrent || (cj.Spec.Suspend != nil && *cj.Spec.Suspend) || cj.DeletionTimestamp != nil || len(cj.Status.Active) != 1 {
		return "", ""
	}
	ref := cj.Status.Active[0]
	if ref.Namespace == cj.Namespace && ref.Kind == "Job" && ref.APIVersion == "batch/v1" && ref.Name != "" {
		return ref.Name, string(ref.UID)
	}
	return "", ""
}

// MapCronJobs projects resource status only; optional evidence is supplied explicitly.
func MapCronJobs(items []batchv1.CronJob, now time.Time, latestEvents map[string]dto.EventBriefDTO) []dto.CronJobDTO {
	out := make([]dto.CronJobDTO, 0, len(items))
	for _, cj := range items {
		var lastEvent *dto.EventBriefDTO
		if ev, ok := latestEvents[cj.Name]; ok {
			evCopy := ev
			lastEvent = &evCopy
		}

		age := int64(0)
		if !cj.CreationTimestamp.IsZero() {
			age = int64(now.Sub(cj.CreationTimestamp.Time).Seconds())
		}

		suspend := false
		if cj.Spec.Suspend != nil {
			suspend = *cj.Spec.Suspend
		}
		carrier := relationships.Capture(&cj, relationships.CronJobDescriptor)
		carrier = relationships.WithObjectReferences(carrier, relationships.PodSpecReferences(cj.Namespace, "spec.jobTemplate.spec.template.spec", cj.Spec.JobTemplate.Spec.Template.Spec))

		activeName, activeUID := forbiddenActiveJob(&cj)
		var zone string
		if cj.Spec.TimeZone != nil {
			zone = *cj.Spec.TimeZone
		}
		out = append(out, dto.CronJobDTO{
			ActiveJobName: activeName, ActiveJobUID: activeUID, TimeZone: zone, StartingDeadlineSeconds: cj.Spec.StartingDeadlineSeconds, ResourceVersion: cj.ResourceVersion,
			ResourceRelationshipCarrier: carrier,
			UID:                         string(cj.UID),
			Name:                        cj.Name,
			Namespace:                   cj.Namespace,
			Labels:                      cj.Labels,
			Annotations:                 cj.Annotations,
			Schedule:                    cj.Spec.Schedule,
			ScheduleHint:                cronScheduleHint(cj.Spec.Schedule),
			Suspend:                     suspend,
			Active:                      int32(len(cj.Status.Active)),
			LastScheduleTime:            jobs.TimeFrom(cj.Status.LastScheduleTime),
			LastSuccessfulTime:          jobs.TimeFrom(cj.Status.LastSuccessfulTime),
			AgeSec:                      age,
			LastEvent:                   lastEvent,
		})
	}

	return out
}
