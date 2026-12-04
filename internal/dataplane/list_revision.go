package dataplane

import (
	"context"
	"strconv"
	"strings"
	"time"
)

// ListSnapshotRevisionEnvelope is a compact JSON body for cheap list revision polling.
type ListSnapshotRevisionEnvelope struct {
	Active             string `json:"active"`
	Kind               string `json:"kind"`
	Namespace          string `json:"namespace,omitempty"`
	Revision           string `json:"revision"`
	ProjectionRevision string `json:"projectionRevision,omitempty"`
	Known              bool   `json:"known"`
	Observed           string `json:"observed,omitempty"`
	Freshness          string `json:"freshness,omitempty"`
	State              string `json:"state,omitempty"`
}

// ListRevisionKindNeedsNamespace is true for namespaced list kinds.
func ListRevisionKindNeedsNamespace(k ResourceKind) bool {
	switch k {
	case ResourceKindNamespaces,
		ResourceKindNodes,
		ResourceKindPersistentVolumes,
		ResourceKindClusterRoles,
		ResourceKindClusterRoleBindings,
		ResourceKindCRDs,
		ResourceKindClusterCustomResources:
		return false
	default:
		return true
	}
}

// ParseListRevisionResourceKind maps API query values to scheduler resource kinds.
func ParseListRevisionResourceKind(s string) (ResourceKind, bool) {
	switch strings.TrimSpace(s) {
	case string(ResourceKindNamespaces):
		return ResourceKindNamespaces, true
	case string(ResourceKindNodes):
		return ResourceKindNodes, true
	case string(ResourceKindPersistentVolumes):
		return ResourceKindPersistentVolumes, true
	case string(ResourceKindClusterRoles):
		return ResourceKindClusterRoles, true
	case string(ResourceKindClusterRoleBindings):
		return ResourceKindClusterRoleBindings, true
	case string(ResourceKindCRDs):
		return ResourceKindCRDs, true
	case string(ResourceKindClusterCustomResources):
		return ResourceKindClusterCustomResources, true
	case string(ResourceKindPods):
		return ResourceKindPods, true
	case string(ResourceKindCustomResources):
		return ResourceKindCustomResources, true
	case string(ResourceKindDeployments):
		return ResourceKindDeployments, true
	case string(ResourceKindServices):
		return ResourceKindServices, true
	case string(ResourceKindIngresses):
		return ResourceKindIngresses, true
	case string(ResourceKindNetworkPolicies):
		return ResourceKindNetworkPolicies, true
	case string(ResourceKindPVCs):
		return ResourceKindPVCs, true
	case string(ResourceKindConfigMaps):
		return ResourceKindConfigMaps, true
	case string(ResourceKindSecrets):
		return ResourceKindSecrets, true
	case string(ResourceKindServiceAccounts):
		return ResourceKindServiceAccounts, true
	case string(ResourceKindRoles):
		return ResourceKindRoles, true
	case string(ResourceKindRoleBindings):
		return ResourceKindRoleBindings, true
	case string(ResourceKindHelmReleases):
		return ResourceKindHelmReleases, true
	case string(ResourceKindDaemonSets):
		return ResourceKindDaemonSets, true
	case string(ResourceKindStatefulSets):
		return ResourceKindStatefulSets, true
	case string(ResourceKindReplicaSets):
		return ResourceKindReplicaSets, true
	case string(ResourceKindJobs):
		return ResourceKindJobs, true
	case string(ResourceKindCronJobs):
		return ResourceKindCronJobs, true
	case string(ResourceKindHPAs):
		return ResourceKindHPAs, true
	case string(ResourceKindResourceQuotas):
		return ResourceKindResourceQuotas, true
	case string(ResourceKindLimitRanges):
		return ResourceKindLimitRanges, true
	default:
		return "", false
	}
}

func fillListRevisionEnvFromSnap[I any](env *ListSnapshotRevisionEnvelope, snap Snapshot[I], nerr *NormalizedError) {
	env.Known = true
	env.Revision = strconv.FormatUint(snap.Meta.Revision, 10)
	if !snap.Meta.ObservedAt.IsZero() {
		env.Observed = snap.Meta.ObservedAt.UTC().Format(time.RFC3339Nano)
	}
	env.Freshness = string(snap.Meta.Freshness)
	env.State = CoarseState(nerr, len(snap.Items))
}

func (p *clusterPlane) listSnapshotRevision(kind ResourceKind, namespace string) ListSnapshotRevisionEnvelope {
	env := ListSnapshotRevisionEnvelope{Kind: string(kind), Namespace: namespace, Revision: "0"}
	switch kind {
	case ResourceKindNamespaces:
		snap, ok := peekClusterSnapshot(&p.nsStore)
		if !ok {
			return env
		}
		fillListRevisionEnvFromSnap(&env, snap, snap.Err)
	case ResourceKindNodes:
		snap, ok := peekClusterSnapshot(&p.nodesStore)
		if !ok {
			return env
		}
		fillListRevisionEnvFromSnap(&env, snap, snap.Err)
	case ResourceKindPersistentVolumes:
		snap, ok := peekClusterSnapshot(&p.persistentVolumesStore)
		if !ok {
			return env
		}
		fillListRevisionEnvFromSnap(&env, snap, snap.Err)
	case ResourceKindClusterRoles:
		snap, ok := peekClusterSnapshot(&p.clusterRolesStore)
		if !ok {
			return env
		}
		fillListRevisionEnvFromSnap(&env, snap, snap.Err)
	case ResourceKindClusterRoleBindings:
		snap, ok := peekClusterSnapshot(&p.clusterRoleBindingsStore)
		if !ok {
			return env
		}
		fillListRevisionEnvFromSnap(&env, snap, snap.Err)
	case ResourceKindCRDs:
		snap, ok := peekClusterSnapshot(&p.crdsStore)
		if !ok {
			return env
		}
		fillListRevisionEnvFromSnap(&env, snap, snap.Err)
	case ResourceKindClusterCustomResources:
		snap, ok := peekClusterSnapshot(&p.clusterCustomResourcesStore)
		if !ok {
			return env
		}
		fillListRevisionEnvFromSnap(&env, snap, snap.Err)
	case ResourceKindPods:
		snap, ok := peekNamespacedSnapshot(&p.podsStore, namespace)
		if !ok {
			return env
		}
		fillListRevisionEnvFromSnap(&env, snap, snap.Err)
	case ResourceKindCustomResources:
		snap, ok := peekNamespacedSnapshot(&p.customResourcesStore, namespace)
		if !ok {
			return env
		}
		fillListRevisionEnvFromSnap(&env, snap, snap.Err)
	case ResourceKindDeployments:
		snap, ok := peekNamespacedSnapshot(&p.depsStore, namespace)
		if !ok {
			return env
		}
		fillListRevisionEnvFromSnap(&env, snap, snap.Err)
	case ResourceKindServices:
		snap, ok := peekNamespacedSnapshot(&p.svcsStore, namespace)
		if !ok {
			return env
		}
		fillListRevisionEnvFromSnap(&env, snap, snap.Err)
	case ResourceKindIngresses:
		snap, ok := peekNamespacedSnapshot(&p.ingStore, namespace)
		if !ok {
			return env
		}
		fillListRevisionEnvFromSnap(&env, snap, snap.Err)
	case ResourceKindNetworkPolicies:
		snap, ok := peekNamespacedSnapshot(&p.networkPoliciesStore, namespace)
		if !ok {
			return env
		}
		fillListRevisionEnvFromSnap(&env, snap, snap.Err)
	case ResourceKindPVCs:
		snap, ok := peekNamespacedSnapshot(&p.pvcsStore, namespace)
		if !ok {
			return env
		}
		fillListRevisionEnvFromSnap(&env, snap, snap.Err)
	case ResourceKindConfigMaps:
		snap, ok := peekNamespacedSnapshot(&p.cmsStore, namespace)
		if !ok {
			return env
		}
		fillListRevisionEnvFromSnap(&env, snap, snap.Err)
	case ResourceKindSecrets:
		snap, ok := peekNamespacedSnapshot(&p.secsStore, namespace)
		if !ok {
			return env
		}
		fillListRevisionEnvFromSnap(&env, snap, snap.Err)
	case ResourceKindServiceAccounts:
		snap, ok := peekNamespacedSnapshot(&p.saStore, namespace)
		if !ok {
			return env
		}
		fillListRevisionEnvFromSnap(&env, snap, snap.Err)
	case ResourceKindRoles:
		snap, ok := peekNamespacedSnapshot(&p.rolesStore, namespace)
		if !ok {
			return env
		}
		fillListRevisionEnvFromSnap(&env, snap, snap.Err)
	case ResourceKindRoleBindings:
		snap, ok := peekNamespacedSnapshot(&p.roleBindingsStore, namespace)
		if !ok {
			return env
		}
		fillListRevisionEnvFromSnap(&env, snap, snap.Err)
	case ResourceKindHelmReleases:
		snap, ok := peekNamespacedSnapshot(&p.helmReleasesStore, namespace)
		if !ok {
			return env
		}
		fillListRevisionEnvFromSnap(&env, snap, snap.Err)
	case ResourceKindDaemonSets:
		snap, ok := peekNamespacedSnapshot(&p.dsStore, namespace)
		if !ok {
			return env
		}
		fillListRevisionEnvFromSnap(&env, snap, snap.Err)
	case ResourceKindStatefulSets:
		snap, ok := peekNamespacedSnapshot(&p.stsStore, namespace)
		if !ok {
			return env
		}
		fillListRevisionEnvFromSnap(&env, snap, snap.Err)
	case ResourceKindReplicaSets:
		snap, ok := peekNamespacedSnapshot(&p.rsStore, namespace)
		if !ok {
			return env
		}
		fillListRevisionEnvFromSnap(&env, snap, snap.Err)
	case ResourceKindJobs:
		snap, ok := peekNamespacedSnapshot(&p.jobsStore, namespace)
		if !ok {
			return env
		}
		fillListRevisionEnvFromSnap(&env, snap, snap.Err)
	case ResourceKindCronJobs:
		snap, ok := peekNamespacedSnapshot(&p.cjStore, namespace)
		if !ok {
			return env
		}
		fillListRevisionEnvFromSnap(&env, snap, snap.Err)
		env.ProjectionRevision = p.cronJobEvidenceRevision(namespace, snap, time.Now())
	case ResourceKindHPAs:
		snap, ok := peekNamespacedSnapshot(&p.hpaStore, namespace)
		if !ok {
			return env
		}
		fillListRevisionEnvFromSnap(&env, snap, snap.Err)
	case ResourceKindResourceQuotas:
		snap, ok := peekNamespacedSnapshot(&p.rqStore, namespace)
		if !ok {
			return env
		}
		fillListRevisionEnvFromSnap(&env, snap, snap.Err)
	case ResourceKindLimitRanges:
		snap, ok := peekNamespacedSnapshot(&p.lrStore, namespace)
		if !ok {
			return env
		}
		fillListRevisionEnvFromSnap(&env, snap, snap.Err)
	default:
		return env
	}
	return env
}

// Sample only cell headers, never project rows during a revision probe. Expiry
// matters even when the store revision has not changed. An unusable upstream
// cell suppresses downstream churn until the join is possible again.
func (p *clusterPlane) cronJobEvidenceRevision(ns string, cjs CronJobsSnapshot, now time.Time) string {
	ttl := scheduleTTL(p.currentPolicy())
	jobs, _ := peekNamespacedSnapshot(&p.jobsStore, ns)
	if !scheduleCellOK(cjs, now, ttl) || !scheduleCellOK(jobs, now, ttl) {
		return "none"
	}
	key := strconv.FormatUint(cjs.Meta.Revision, 10) + "/" + strconv.FormatUint(jobs.Meta.Revision, 10)
	pods, _ := peekNamespacedSnapshot(&p.podsStore, ns)
	if scheduleCellOK(pods, now, ttl) {
		key += "/" + strconv.FormatUint(pods.Meta.Revision, 10)
	}
	return key
}

// ListSnapshotRevision returns the current revision for a dataplane list cell without scheduling fetches.
func (m *manager) ListSnapshotRevision(ctx context.Context, clusterName string, kind ResourceKind, namespace string) (ListSnapshotRevisionEnvelope, error) {
	if kind == ResourceKindCronJobs {
		m.mu.RLock()
		p := m.planes[clusterName]
		m.mu.RUnlock()
		if p == nil {
			return ListSnapshotRevisionEnvelope{Active: clusterName, Kind: string(kind), Namespace: namespace, Revision: "0"}, nil
		}
		env := p.listSnapshotRevision(kind, namespace)
		env.Active = clusterName
		return env, nil
	}
	planeAny, err := m.PlaneForCluster(ctx, clusterName)
	if err != nil {
		return ListSnapshotRevisionEnvelope{}, err
	}
	env := planeAny.(*clusterPlane).listSnapshotRevision(kind, namespace)
	env.Active = clusterName
	return env, nil
}
