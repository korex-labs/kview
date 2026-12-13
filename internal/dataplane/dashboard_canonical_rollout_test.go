package dataplane

import (
	"testing"
	"time"

	"github.com/korex-labs/kview/v5/internal/kube/dto"
	"github.com/korex-labs/kview/v5/internal/kube/resource/deployments"
	"github.com/korex-labs/kview/v5/internal/kube/resource/pods"
	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

func TestCanonicalDashboardAvailableDeploymentRollout(t *testing.T) {
	const ns, target, rule = "checkout", "api-new-bbbbb", "pod_crash_loop_waiting"
	for _, tc := range []struct {
		name  string
		crash bool
		stale bool
	}{
		{name: "new replica crash loops", crash: true},
		{name: "healthy rollout"},
		{name: "stale pod evidence", crash: true, stale: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := newExplanationTestManager(t)
			p := addExplanationTestPlane(m, "rollout")
			now := time.Now().UTC()
			meta := p.snapshotMetaHot(now)
			inventory := NamespaceSnapshot{Meta: meta, Items: []dto.NamespaceListItemDTO{{Name: ns}}}
			setClusterSnapshot(&p.nsStore, inventory)

			// One desired replica and one surge Pod. The old replica alone satisfies availability.
			one := int32(1)
			dep := appsv1.Deployment{
				ObjectMeta: metav1.ObjectMeta{Name: "api", Namespace: ns, UID: "deployment"},
				Spec:       appsv1.DeploymentSpec{Replicas: &one},
				Status: appsv1.DeploymentStatus{
					Replicas: 2, UpdatedReplicas: 1, ReadyReplicas: 1, AvailableReplicas: 1,
					Conditions: []appsv1.DeploymentCondition{{Type: appsv1.DeploymentAvailable, Status: corev1.ConditionTrue}},
				},
			}
			running := corev1.ContainerStatus{Name: "api", Ready: true, State: corev1.ContainerState{Running: &corev1.ContainerStateRunning{}}}
			old := corev1.Pod{
				ObjectMeta: metav1.ObjectMeta{Name: "api-old-aaaaa", Namespace: ns, UID: "old"},
				Status:     corev1.PodStatus{Phase: corev1.PodRunning, ContainerStatuses: []corev1.ContainerStatus{running}},
			}
			next := old.DeepCopy()
			next.Name, next.UID = target, "new"
			if tc.crash {
				next.Status.ContainerStatuses[0] = corev1.ContainerStatus{
					Name: "api", RestartCount: 1,
					State: corev1.ContainerState{Waiting: &corev1.ContainerStateWaiting{Reason: "CrashLoopBackOff"}},
				}
			} else {
				dep.Status.ReadyReplicas = 2
			}
			deps := deployments.MapDeployments([]appsv1.Deployment{dep}, now)
			if len(deps) != 1 || deps[0].Status != "Available" || deps[0].Ready != "1/1" {
				t.Fatalf("deployment projection: %+v", deps)
			}
			setNamespacedSnapshot(&p.depsStore, ns, DeploymentsSnapshot{Meta: meta, Items: deps})
			podMeta := meta
			wantStatus := "available"
			if tc.stale {
				podMeta.ObservedAt = now.Add(-time.Hour)
				podMeta.Freshness = FreshnessClassStale
				wantStatus = "source-stale"
			}
			rows := pods.MapPodListItems([]corev1.Pod{old, *next}, nil, podMeta.ObservedAt)
			if len(rows) != 2 || rows[0].Ready != "1/1" || rows[1].Phase != "Running" || (tc.crash && rows[1].Ready != "0/1") {
				t.Fatalf("pod projection: %+v", rows)
			}
			setNamespacedSnapshot(&p.podsStore, ns, PodsSnapshot{Meta: podMeta, Items: rows})

			names := []string{ns}
			resources, panel, _, _ := m.aggregateClusterDashboard(p, inventory, names, 1, NodesSnapshot{}, "empty", ClusterDashboardListOptions{})
			if resources.Deployments != 1 || resources.Pods != 2 || panel.AggregateFreshness != string(podMeta.Freshness) {
				t.Fatalf("deployments=%d pods=%d freshness=%q", resources.Deployments, resources.Pods, panel.AggregateFreshness)
			}
			// Stale positives remain visible but cannot prove a current observation.
			projection := m.canonicalDashboardSignals(p, inventory, names, NodesSnapshot{}, now)
			if e := projection.domainEvidence(ns, rule); e.status != wantStatus || e.known == tc.stale {
				t.Fatalf("crash-loop coverage: %+v, want %s", e, wantStatus)
			}
			matches := 0
			for _, signal := range panel.Items {
				switch signal.SignalType {
				case "deployment_unavailable":
					t.Fatalf("available deployment marked unavailable: %+v", signal)
				case rule:
					matches++
					if signal.Severity != "high" || signal.Scope != "namespace" || signal.ScopeLocation != ns ||
						signal.Namespace != ns || signal.Kind != "Pod" || signal.Name != target ||
						signal.ResourceKind != "Pod" || signal.ResourceName != target ||
						projection.identities[canonicalKey(signal.Namespace, signal.ResourceKind, signal.ResourceName)] != "new" {
						t.Fatalf("wrong crash-loop target or severity: %+v", signal)
					}
				}
			}
			if (tc.crash && matches != 1) || (!tc.crash && panel.Total != 0) {
				t.Fatalf("crash-loop count=%d, panel=%+v", matches, panel)
			}
		})
	}
}
