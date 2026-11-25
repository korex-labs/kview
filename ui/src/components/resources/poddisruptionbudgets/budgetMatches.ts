import type { Budget } from "./budgetApi";

// policy/v1: null selects nothing; an empty selector matches even an unlabeled Pod.
export function budgetMatches(selector: Budget["selector"], labels: Record<string, string>): boolean {
  if (selector === null) return false;
  const has = (key: string) => Object.prototype.hasOwnProperty.call(labels, key);
  return Object.entries(selector.matchLabels ?? {}).every(([key, value]) => has(key) && labels[key] === value)
    && (selector.matchExpressions ?? []).every(({ key, operator, values }) => {
      switch (operator) {
        case "Exists": return has(key);
        case "DoesNotExist": return !has(key);
        case "In": return has(key) && !!values?.includes(labels[key]);
        case "NotIn": return !has(key) || !values?.includes(labels[key]);
        default: throw new Error("Unsupported disruption budget selector.");
      }
    });
}
