// The array is authoritative; older Saved Views may only have the CSV field.
export function normalizeSignalFilters(input: unknown, legacy: unknown): string[] {
  const ids = (values: unknown[]) => Array.from(new Set(values.flatMap((value) =>
    typeof value === "string" ? value.split(",").map((id) => id.trim()).filter(Boolean) : [])));
  let filters = ids(Array.isArray(input) ? input : []);
  if (!filters.length) filters = ids([legacy]);
  const derived = filters.find((id) => id.startsWith("derived"));
  if (derived) return [derived];
  const direct = filters.filter((id) => id !== "top" && id !== "all");
  return direct.length ? direct : [filters.includes("all") ? "all" : "top"];
}

export function selectDashboardSignalFilter(current: string[], id: string, combined: boolean): string[] {
  if (!combined || id === "all" || id === "top" || id.startsWith("derived")) return [id];
  return normalizeSignalFilters(current.includes(id)
    ? current.filter((item) => item !== id)
    : [...current.filter((item) => !item.startsWith("derived")), id], "all");
}
