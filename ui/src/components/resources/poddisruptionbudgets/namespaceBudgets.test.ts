import { afterEach, expect, it, vi } from "vitest";
import { createBudgetCache } from "./namespaceBudgets";
import { budgetMatches } from "./budgetMatches";
import type { Budget, BudgetScope } from "./budgetApi";

const scope = { context: "alpha", namespace: "apps", token: "session" };
afterEach(() => vi.useRealTimers());
it("bounds completed lists, isolates credentials and scope, and expires even empty results", async () => {
  vi.useFakeTimers();
  const load = vi.fn(async () => []);
  const read = createBudgetCache(load);
  await read(scope); await read(scope);
  expect(load).toHaveBeenCalledTimes(1);
  await read({ ...scope, token: "second" }); await read({ ...scope, context: "beta" }); await read({ ...scope, namespace: "other" });
  expect(load).toHaveBeenCalledTimes(4);
  vi.advanceTimersByTime(30_000); await read(scope); await read(scope, true);
  expect(load).toHaveBeenCalledTimes(6);
  for (let i = 0; i < 32; ++i) await read({ ...scope, namespace: `ns-${i}` });
  await read(scope); expect(load).toHaveBeenCalledTimes(39);
});
it("shares in-flight work, cancels only abandoned loads and ignores their late completion", async () => {
  const loads: { resolve: (items: Budget[]) => void; signal: AbortSignal }[] = [];
  const read = createBudgetCache((s: BudgetScope) => new Promise(resolve => loads.push({ resolve, signal: s.signal! })));
  const a = new AbortController(), b = new AbortController();
  const first = read({ ...scope, signal: a.signal }); const second = read({ ...scope, signal: b.signal });
  expect(loads).toHaveLength(1);
  a.abort(); expect(loads[0].signal.aborted).toBe(false);
  b.abort(); expect(loads[0].signal.aborted).toBe(true);
  const replacement = read(scope); loads[1].resolve([]); await replacement;
  loads[0].resolve([{} as Budget]);
  expect((await Promise.allSettled([first, second])).map(p => p.status)).toEqual(["rejected", "rejected"]);
  expect(await read(scope)).toEqual([]); expect(loads).toHaveLength(2);
});
it("a denied forced refresh invalidates prior success and does not poison retry", async () => {
  const load = vi.fn().mockResolvedValueOnce([]).mockRejectedValueOnce(new Error("denied")).mockResolvedValueOnce([]);
  const read = createBudgetCache(load);
  await read(scope); await expect(read(scope, true)).rejects.toThrow("denied");
  await read(scope); expect(load).toHaveBeenCalledTimes(3);
});
it("evaluates policy/v1 selectors against own labels, including prototype-named and empty labels", () => {
  const labels = { constructor: "", app: "web" };
  expect(budgetMatches(null, labels)).toBe(false); expect(budgetMatches({}, {})).toBe(true);
  expect(budgetMatches({ matchLabels: { constructor: "" }, matchExpressions: [
    { key: "app", operator: "In", values: ["web"] }, { key: "constructor", operator: "Exists" },
    { key: "__proto__", operator: "DoesNotExist" }, { key: "toString", operator: "NotIn", values: [""] },
  ] }, labels)).toBe(true);
  for (const [operator, key] of [["NotIn", "app"], ["In", "absent"], ["Exists", "toString"], ["DoesNotExist", "constructor"]]) {
    expect(budgetMatches({ matchExpressions: [{ operator, key, values: ["web"] }] }, labels)).toBe(false);
  }
});
