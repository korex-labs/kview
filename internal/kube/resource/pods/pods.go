package pods

import (
	"context"
	"fmt"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/korex-labs/kview/v5/internal/cluster"
	"github.com/korex-labs/kview/v5/internal/kube/dto"
	"github.com/korex-labs/kview/v5/internal/kube/resource/relationships"
)

func ListPods(ctx context.Context, c *cluster.Clients, namespace string) ([]dto.PodListItemDTO, error) {
	pods, err := c.Clientset.CoreV1().Pods(namespace).List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}

	// Optional Events are enriched by the dataplane after authoritative rows
	// have been published. A denied or slow Events LIST must not delay Pods.
	return podListItems(pods.Items, nil, time.Now()), nil
}

func podListItems(items []corev1.Pod, latestEvents map[string]dto.EventBriefDTO, now time.Time) []dto.PodListItemDTO {
	return MapPodListItems(items, latestEvents, now)
}

// MapPodListItems maps pods without making API calls.
func MapPodListItems(pods []corev1.Pod, latestEvents map[string]dto.EventBriefDTO, now time.Time) []dto.PodListItemDTO {
	out := make([]dto.PodListItemDTO, 0, len(pods))
	for _, p := range pods {
		var lastEvent *dto.EventBriefDTO
		if ev, ok := latestEvents[p.Name]; ok {
			evCopy := ev
			lastEvent = &evCopy
		}
		var readyCount, totalCount int
		var restarts int32

		waitingReasons := podContainerWaitingReasons(p.Status.InitContainerStatuses, p.Status.ContainerStatuses)
		for _, cs := range p.Status.ContainerStatuses {
			totalCount++
			if cs.Ready {
				readyCount++
			}
			restarts += cs.RestartCount
		}

		age := int64(0)
		createdAt := int64(0)
		if !p.CreationTimestamp.IsZero() {
			createdAt = p.CreationTimestamp.Unix()
			age = int64(now.Sub(p.CreationTimestamp.Time).Seconds())
		}

		cpuReq, cpuLim, memReq, memLim := sumContainerResources(p.Spec.Containers)
		carrier := relationships.Capture(&p, relationships.PodDescriptor)
		carrier = relationships.WithObjectReferences(carrier, relationships.PodSpecReferences(p.Namespace, "spec", p.Spec))
		carrier = relationships.WithLabels(carrier, p.Labels)
		out = append(out, dto.PodListItemDTO{
			ResourceRelationshipCarrier: carrier,
			UID:                         string(p.UID),
			CreatedAt:                   createdAt,
			Name:                        p.Name,
			Namespace:                   p.Namespace,
			Labels:                      p.Labels,
			Annotations:                 p.Annotations,
			LabelsObserved:              true,
			Terminating:                 p.DeletionTimestamp != nil,
			Node:                        p.Spec.NodeName,
			Phase:                       string(p.Status.Phase),
			Ready:                       FmtReady(readyCount, totalCount),
			Restarts:                    restarts,
			AgeSec:                      age,
			LastEvent:                   lastEvent,
			ContainerWaitingReasons:     waitingReasons,
			HealthReason:                podHealthReason(p.Status.Conditions),
			CPURequestMilli:             cpuReq,
			CPULimitMilli:               cpuLim,
			MemoryRequestBytes:          memReq,
			MemoryLimitBytes:            memLim,
		})
	}
	return out
}

func podHealthReason(conditions []corev1.PodCondition) string {
	for _, cond := range conditions {
		if cond.Status != corev1.ConditionTrue && cond.Reason != "" {
			return cond.Reason
		}
	}
	return ""
}

func podContainerWaitingReasons(statusGroups ...[]corev1.ContainerStatus) []string {
	seen := map[string]struct{}{}
	var out []string
	for _, statuses := range statusGroups {
		for _, cs := range statuses {
			if cs.State.Waiting == nil || cs.State.Waiting.Reason == "" {
				continue
			}
			reason := cs.State.Waiting.Reason
			if _, ok := seen[reason]; ok {
				continue
			}
			seen[reason] = struct{}{}
			out = append(out, reason)
		}
	}
	return out
}

// sumContainerResources aggregates CPU (milli) and memory (bytes) requests and
// limits across a pod's containers. Missing values contribute 0; the resulting
// totals represent pod-level request/limit anchors used by downstream
// percent-of-limit calculations.
func sumContainerResources(containers []corev1.Container) (cpuReq, cpuLim, memReq, memLim int64) {
	for _, c := range containers {
		if q, ok := c.Resources.Requests[corev1.ResourceCPU]; ok {
			cpuReq += q.MilliValue()
		}
		if q, ok := c.Resources.Limits[corev1.ResourceCPU]; ok {
			cpuLim += q.MilliValue()
		}
		if q, ok := c.Resources.Requests[corev1.ResourceMemory]; ok {
			memReq += q.Value()
		}
		if q, ok := c.Resources.Limits[corev1.ResourceMemory]; ok {
			memLim += q.Value()
		}
	}
	return
}

func FmtReady(ready, total int) string {
	if total == 0 {
		return "0/0"
	}
	return fmt.Sprintf("%d/%d", ready, total)
}
