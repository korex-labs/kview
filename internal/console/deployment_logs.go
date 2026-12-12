package console

import (
	"context"
	"errors"
	"time"

	v1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/kubernetes"
)

func deploymentLogPod(parent context.Context, client kubernetes.Interface, ns, name string) (string, error) {
	ctx, cancel := context.WithTimeout(parent, 10*time.Second)
	defer cancel()
	d, err := client.AppsV1().Deployments(ns).Get(ctx, name, metav1.GetOptions{})
	if err != nil {
		return "", err
	}
	selector, err := metav1.LabelSelectorAsSelector(d.Spec.Selector)
	if err != nil || d.UID == "" || d.Namespace != ns || d.Name != name || d.Spec.Selector == nil || selector.Empty() {
		return "", errors.New("deployment has no usable identity or selector")
	}
	opts := metav1.ListOptions{LabelSelector: selector.String(), Limit: 500}
	sets, err := client.AppsV1().ReplicaSets(ns).List(ctx, opts)
	if err != nil {
		return "", err
	}
	if sets.Continue != "" || len(sets.Items) > 500 {
		return "", errors.New("too many replica sets to select a log stream")
	}
	owned := map[types.UID]string{}
	for _, rs := range sets.Items {
		ref := metav1.GetControllerOf(&rs)
		if rs.Namespace == ns && rs.UID != "" && ref != nil && ref.Kind == "Deployment" && ref.Name == name && ref.UID == d.UID {
			owned[rs.UID] = rs.Name
		}
	}
	if len(owned) == 0 {
		return "", errors.New("deployment has no owned replica sets")
	}
	pods, err := client.CoreV1().Pods(ns).List(ctx, opts)
	if err != nil {
		return "", err
	}
	if pods.Continue != "" || len(pods.Items) > 500 {
		return "", errors.New("too many pods to select a log stream")
	}
	best := ""
	bestRank := -1
	for _, p := range pods.Items {
		ref := metav1.GetControllerOf(&p)
		if p.Namespace != ns || !validPart(p.Name) || ref == nil || ref.Kind != "ReplicaSet" || ref.Name == "" || owned[ref.UID] != ref.Name {
			continue
		}
		rank := 0
		if p.DeletionTimestamp == nil {
			rank += 4
		}
		if p.Status.Phase == v1.PodRunning {
			rank += 2
			for _, cond := range p.Status.Conditions {
				if cond.Type == v1.PodReady && cond.Status == v1.ConditionTrue {
					rank++
					break
				}
			}
		}
		if rank > bestRank || rank == bestRank && p.Name < best {
			best = p.Name
			bestRank = rank
		}
	}
	if best == "" {
		return "", errors.New("deployment has no owned pods")
	}
	return best, nil
}
