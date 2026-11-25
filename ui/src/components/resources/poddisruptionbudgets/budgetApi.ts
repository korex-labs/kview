import { apiGetWithContext, toApiError } from "../../../api";

export const budgetResource = "poddisruptionbudgets";
type Selector = { matchLabels?: Record<string, string>; matchExpressions?: { key: string; operator: string; values?: string[] }[] };
export type Budget = {
  name: string; namespace: string; uid: string; selector: Selector | null;
  minAvailable: string | null; maxUnavailable: string | null;
  currentHealthy: number; desiredHealthy: number; expectedPods: number; disruptionsAllowed: number;
  generation: number; observedGeneration: number;
};
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function validSelector(value: unknown): boolean {
  if (value === null) return true;
  if (!isRecord(value) || Object.keys(value).some(k => k !== "matchLabels" && k !== "matchExpressions")) return false;
  const { matchLabels, matchExpressions } = value;
  if (matchLabels !== undefined && (!isRecord(matchLabels) || Object.values(matchLabels).some(v => typeof v !== "string"))) return false;
  return matchExpressions === undefined || (Array.isArray(matchExpressions) && matchExpressions.every(expr => {
    if (!isRecord(expr) || typeof expr.key !== "string" || !expr.key) return false;
    const values = expr.values;
    if (expr.operator === "Exists" || expr.operator === "DoesNotExist") return values === undefined || (Array.isArray(values) && !values.length);
    return (expr.operator === "In" || expr.operator === "NotIn") && Array.isArray(values) && values.length > 0 && values.every(v => typeof v === "string");
  }));
}
export function selectorText(selector: Selector | null | undefined) {
  if (selector === undefined) return "Unknown";
  if (selector === null) return "No Pods";
  const clauses = Object.entries(selector.matchLabels ?? {}).map(([key, value]) => `${key}=${value}`);
  for (const { key, operator, values } of selector.matchExpressions ?? []) {
    clauses.push(operator === "Exists" ? key : operator === "DoesNotExist" ? `!${key}` : `${key} ${operator} (${(values ?? []).join(", ")})`);
  }
  return clauses.join(", ") || "All Pods in namespace";
}
export function statusCurrency(item: Budget) {
  if (!item.generation || !item.observedGeneration) return "Not yet verified";
  return item.generation === item.observedGeneration ? "Current" : "Stale";
}
export function budgetError(error: unknown) {
  const { status, message } = toApiError(error);
  return status === 403 ? "Access denied by Kubernetes." : message || "Unable to read disruption budgets.";
}
export type BudgetScope = { context: string; namespace: string; token: string; signal?: AbortSignal };
function params({ context, namespace }: BudgetScope) {
  if (!context || !namespace) throw new Error("Select a context and namespace first.");
  return new URLSearchParams({ namespace });
}
export async function listBudgets(scope: BudgetScope) {
  const query = params(scope);
  const data = await apiGetWithContext<{ active: string; items: Budget[] }>(`/api/${budgetResource}?${query}`, scope.token, scope.context, { signal: scope.signal });
  if (data?.active !== scope.context || !Array.isArray(data.items) || data.items.some(b => !b?.name || b.namespace !== scope.namespace || !validSelector(b.selector))) throw new Error("Disruption budget list unavailable for this namespace.");
  return data.items;
}
export async function getBudget(scope: BudgetScope, name: string, uid?: string) {
  const query = params(scope);
  const data = await apiGetWithContext<{ active: string; item: Budget }>(`/api/${budgetResource}/${encodeURIComponent(name)}?${query}`, scope.token, scope.context, { signal: scope.signal });
  if (data?.active !== scope.context || data.item?.name !== name || data.item.namespace !== scope.namespace) throw new Error("Disruption budget unavailable for this namespace.");
  if (uid && data.item.uid !== uid) throw new Error("This disruption budget was replaced. Reopen it from the list.");
  return data.item;
}
