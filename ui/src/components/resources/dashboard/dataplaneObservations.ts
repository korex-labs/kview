import type { ApiDashboardDataplaneResponse } from "../../../types/api";

type Item = NonNullable<ApiDashboardDataplaneResponse["item"]>;

// A namespace in totals means at least one cached list, not complete cluster coverage.
export function hasResourceScope(coverage: Item["coverage"]) {
  return coverage.namespacesInResourceTotals > 0 || coverage.resourceTotalsCompleteness === "complete";
}

function observedList(list: Item["visibility"]["nodes"], observedAt?: string) {
  return list.total > 0 || list.completeness === "complete" || (list.state === "empty" && Boolean(observedAt));
}

function hasSessionStats(stats: Item["dataplane"]) {
  return Boolean(stats.startedAt || stats.uptimeSec || stats.requests.total || stats.execution.runs ||
    stats.cache.snapshotsStored || stats.cache.currentBytes || stats.traffic.liveBytes || stats.traffic.hydratedBytes);
}

// Keep independent observations for display only. Never put a warmup reply in the ready cache.
export function dataplaneObservations(item: Item, previous?: DataplaneObservations, ready = false): DataplaneObservations {
  const { visibility, coverage } = item;
  return {
    resources: hasResourceScope(coverage) || Object.entries(item.resources).some(([key, n]) => key !== "totalNamespaces" && typeof n === "number" && n > 0)
      ? { resources: item.resources, coverage } : previous?.resources,
    namespaces: observedList(visibility.namespaces, visibility.namespacesObservedAt) ? visibility.namespaces : previous?.namespaces,
    nodes: observedList(visibility.nodes, visibility.nodesObservedAt) ? visibility.nodes : previous?.nodes,
    stats: ready || hasSessionStats(item.dataplane) ? item.dataplane : previous?.stats,
    usage: item.usage ?? previous?.usage,
    scope: coverage.visibleNamespaces > 0 || observedList(visibility.namespaces, visibility.namespacesObservedAt)
      ? coverage : previous?.scope,
  };
}

export type DataplaneObservations = {
  resources?: Pick<Item, "resources" | "coverage">;
  namespaces?: Item["visibility"]["namespaces"];
  nodes?: Item["visibility"]["nodes"];
  stats?: Item["dataplane"];
  usage?: Item["usage"];
  scope?: Item["coverage"];
};
