export type HistoryRanking = "top10" | "custom";
export type HistoryNamespaceRanking = HistoryRanking | "favourites" | "recent" | "tag";
export type HistoryChartType = "histogram" | "stackedDelta";
export type SeverityChartType = "stackedHistogram" | "lineHistogram" | "stackedDelta";
export type HistoryContextPreferences = {
  severityType: SeverityChartType;
  rulesType: HistoryChartType;
  nodesType: HistoryChartType;
  namespacesType: HistoryChartType;
  rulesMode: HistoryRanking;
  nodesMode: HistoryRanking | "tag";
  namespaceMode: HistoryNamespaceRanking;
  rules: string[];
  nodes: string[];
  namespaces: string[];
  nodeTags: string[];
  namespaceTags: string[];
};
export type HistoryPreferences = {
  days: number;
  hours: number;
  contexts: Record<string, HistoryContextPreferences>;
};
export type HistoryNamespaceFeatures = { favourites: boolean; recent: boolean; tags: boolean; tagIds: readonly string[] };
// Availability is a presentation/query projection, never a preference migration.
export function historyNamespaceRankings(features: HistoryNamespaceFeatures): HistoryNamespaceRanking[] {
  return ["top10", ...(features.favourites ? ["favourites" as const] : []), ...(features.recent ? ["recent" as const] : []), "custom", ...(features.tags && features.tagIds.length ? ["tag" as const] : [])];
}
export function effectiveHistoryNamespaceRanking(mode: HistoryNamespaceRanking, selected: string[], features: HistoryNamespaceFeatures): HistoryNamespaceRanking {
  return historyNamespaceRankings(features).includes(mode) && !(mode === "tag" && selected.length && !selected.some(id => features.tagIds.includes(id))) ? mode : "top10";
}
const record = (input: unknown): Record<string, unknown> => input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : {};
const rankings = ["top10", "custom"];
// Preserve exact identities: never trim or truncate a namespace, rule, or Node UID.
const identity = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 1024;
const selection = (input: unknown): string[] => Array.isArray(input) ? [...new Set(input.filter(identity))].slice(0, 20) : [];
function nodeIdentity(value: string): boolean {
  try {
    const key: unknown = JSON.parse(value);
    return Array.isArray(key) && key.length === 2 && key.every(part => identity(part) && part.length <= 512) && JSON.stringify(key) === value;
  } catch { return false; }
}
export function normalizeHistoryContextPreferences(input?: unknown): HistoryContextPreferences {
  // Migrate the previous browser preference without accepting it on the API.
  const raw = { ...record(input) };
  const type = (value: unknown, legacyMode: unknown): HistoryChartType =>
    value === "stackedDelta" || (value === undefined && legacyMode === "topChanges10") ? "stackedDelta" : "histogram";
  const types = {
    rulesType: type(raw.rulesType, raw.rulesMode), nodesType: type(raw.nodesType, raw.nodesMode),
    namespacesType: type(raw.namespacesType, raw.namespaceMode),
  };
  return {
    ...types,
    severityType: raw.severityType === "lineHistogram" || raw.severityType === "stackedDelta" ? raw.severityType : "stackedHistogram",
    rulesMode: rankings.includes(raw.rulesMode as string) ? raw.rulesMode as HistoryRanking : "top10",
    nodesMode: raw.nodesMode === "tag" ? "tag" : rankings.includes(raw.nodesMode as string) ? raw.nodesMode as HistoryRanking : "top10",
    namespaceMode: [...rankings, "favourites", "recent", "tag"].includes(raw.namespaceMode as string) ? raw.namespaceMode as HistoryNamespaceRanking : "top10",
    rules: selection(raw.rules), nodes: selection(raw.nodes).filter(nodeIdentity), namespaces: selection(raw.namespaces),
    nodeTags: selection(raw.nodeTags),
    namespaceTags: selection(raw.namespaceTags === undefined ? [raw.tag] : raw.namespaceTags),
  };
}
export const historyPeriods = [
  { days: 1, hours: [0.25, 0.5, 1, 3], defaultHours: 1 },
  { days: 7, hours: [3, 6, 12, 24], defaultHours: 6 },
  { days: 30, hours: [12, 24, 72, 120], defaultHours: 24 },
  { days: 90, hours: [24, 72, 120, 240], defaultHours: 120 },
];
export const historyPeriod = (days: unknown) => historyPeriods.find(period => period.days === days) ?? historyPeriods[0];
export function closestHistoryHours(days: number, previous: number) {
  // Options are ascending: an equal distance keeps the finer bucket.
  return historyPeriod(days).hours.reduce((best, hours) => Math.abs(hours - previous) < Math.abs(best - previous) ? hours : best);
}
export function normalizeHistoryPreferences(input?: unknown): HistoryPreferences {
  const raw = record(input);
  const period = historyPeriod(raw.days);
  return {
    days: period.days,
    hours: typeof raw.hours === "number" && period.hours.includes(raw.hours) ? raw.hours : period.defaultHours,
    contexts: Object.fromEntries(Object.entries(record(raw.contexts)).filter(([key]) => identity(key)).map(([key, value]) => [key, normalizeHistoryContextPreferences(value)])),
  };
}
