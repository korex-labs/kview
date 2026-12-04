import type { InspectTarget } from "./dashboardTypes";

export type HistoryGroup = "severity" | "rules" | "nodes" | "namespaces";
export type HistoryDestination = { filter: string } | { resource: InspectTarget };
export type HistoryNavigate = (destination: HistoryDestination) => void;

// Called only for validated trend series (never use the display label as identity).
export function historyDestinations(group: HistoryGroup, key: string): { filter: string; resource?: InspectTarget } {
  switch (group) {
    case "severity": return { filter: key };
    case "rules": return { filter: `signal:${key}` };
    case "namespaces": return { filter: `namespace:${key}`, resource: { kind: "Namespace", name: key, namespace: "" } };
    case "nodes": {
      const [name, expectedUID] = JSON.parse(key) as [string, string];
      // Dashboard filters use comma-separated IDs. Escape the whole pair before joining.
      return { filter: `node:${encodeURIComponent(key)}`, resource: { kind: "Node", name, namespace: "", expectedUID } };
    }
  }
}

export function nodeFilterLabel(filter: string) {
  try {
    const pair: unknown = JSON.parse(decodeURIComponent(filter.slice(5)));
    if (Array.isArray(pair) && pair.length === 2 && pair.every(s => typeof s === "string" && s)) return `Node: ${pair[0]} (${pair[1]})`;
  } catch { /* Invalid imported filter: do not infer a node name. */ }
  return "Unknown node identity";
}
