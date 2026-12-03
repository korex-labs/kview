import type { ApiDashboardClusterResponse } from "../../../types/api";

export function dashboardResponse(): ApiDashboardClusterResponse {
  return {
    item: {
      plane: {
        profile: "balanced",
        discoveryMode: "auto",
        activationMode: "auto",
        profilesImplemented: [],
        discoveryImplemented: [],
        scope: { namespaces: "all", resourceKinds: "core" },
      },
      visibility: {
        namespaces: {
          total: 1,
          unhealthy: 0,
          freshness: "unknown",
          coverage: "unknown",
          degradation: "none",
          completeness: "unknown",
          state: "empty",
          observerState: "starting",
        },
        nodes: {
          total: 0,
          freshness: "unknown",
          coverage: "unknown",
          degradation: "none",
          completeness: "unknown",
          state: "empty",
          observerState: "not_loaded",
        },
      },
      coverage: {
        visibleNamespaces: 1,
        listOnlyNamespaces: 1,
        detailEnrichedNamespaces: 0,
        relatedEnrichedNamespaces: 0,
        awaitingRelatedRowProjection: 0,
        rowProjectionCachedNamespaces: 0,
        resourceTotalsCompleteness: "unknown",
        namespacesInResourceTotals: 0,
      },
      resources: {
        pods: 0,
        deployments: 0,
        daemonSets: 0,
        statefulSets: 0,
        replicaSets: 0,
        jobs: 0,
        cronJobs: 0,
        horizontalPodAutoscalers: 0,
        services: 0,
        ingresses: 0,
        persistentVolumeClaims: 0,
        configMaps: 0,
        secrets: 0,
        serviceAccounts: 0,
        roles: 0,
        roleBindings: 0,
        helmReleases: 0,
        customResources: 0,
        resourceQuotas: 0,
        limitRanges: 0,
        totalNamespaces: 1,
      },
      signals: {
        total: 0,
        high: 0,
        medium: 0,
        low: 0,
        emptyNamespaces: 0,
        stuckHelmReleases: 0,
        abnormalJobs: 0,
        abnormalCronJobs: 0,
        emptyConfigMaps: 0,
        emptySecrets: 0,
        potentiallyUnusedPVCs: 0,
        potentiallyUnusedServiceAccounts: 0,
        quotaWarnings: 0,
        podRestartSignals: 0,
        workloadWarnings: 0,
        serviceWarnings: 0,
        ingressWarnings: 0,
        pvcWarnings: 0,
        roleWarnings: 0,
        roleBindingWarnings: 0,
        hpaWarnings: 0,
        containerNearLimit: 0,
        nodeResourcePressure: 0,
        itemsTotal: 0,
        itemsOffset: 0,
        itemsLimit: 10,
      },
      derived: {
        nodes: {
          meta: {
            source: "cache",
            coverage: "unknown",
            completeness: "unknown",
            namespacesScope: 1,
          },
          total: 0,
          pods: 0,
          elevatedRestartPods: 0,
          problematicPods: 0,
        },
        helmCharts: {
          meta: {
            source: "cache",
            coverage: "unknown",
            completeness: "unknown",
            namespacesScope: 1,
          },
          total: 0,
        },
      },
      dataplane: {
        uptimeSec: 0,
        requests: { total: 0, freshHits: 0, misses: 0, fetches: 0, errors: 0, hitRatio: 0, fetchRatio: 0 },
        traffic: {
          requestsPerMin: 0,
          liveBytesPerMin: 0,
          avgBytesPerFetch: 0,
          hydratedBytes: 0,
          liveBytes: 0,
        },
        cache: { currentBytes: 0, snapshotsStored: 0, avgBytesPerSnapshot: 0 },
        execution: { runs: 0, avgRunMs: 0, maxRunMs: 0, preemptions: 0 },
        sources: [],
      },
    },
  };
}

export function readyDashboardResponse(): ApiDashboardClusterResponse {
  const res = dashboardResponse();
  if (res.item) {
    res.item.visibility.namespaces.state = "ready";
    res.item.visibility.namespaces.observerState = "ready";
    res.item.coverage.resourceTotalsCompleteness = "complete";
    res.item.coverage.namespacesInResourceTotals = 1;
    res.item.resources.pods = 1;
  }
  return res;
}

export function coldContextSwitchDashboardResponse(): ApiDashboardClusterResponse {
  const res = dashboardResponse();
  if (res.item) {
    res.item.visibility.namespaces.total = 0;
    res.item.visibility.namespaces.observerState = "ready";
    res.item.coverage.visibleNamespaces = 0;
    res.item.coverage.listOnlyNamespaces = 0;
    res.item.resources.totalNamespaces = 0;
  }
  return res;
}
