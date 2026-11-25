import { listBudgets, type Budget, type BudgetScope } from "./budgetApi";

const ttl = 30_000;
const capacity = 32;
type Flight = { controller: AbortController; result: Promise<Budget[]>; readers: number };

// One browser session, no persistence. Cache complete lists, including empty lists, never matches.
export function createBudgetCache(load = listBudgets) {
  const ready = new Map<string, { expires: number; items: Budget[] }>();
  const pending = new Map<string, Flight>();
  return async (scope: BudgetScope, refresh = false): Promise<Budget[]> => {
    const { token, context, namespace, signal } = scope;
    if (!token || !context || !namespace) throw new Error("Missing disruption budget scope.");
    signal?.throwIfAborted();
    const key = JSON.stringify([token, context, namespace]);
    const cached = ready.get(key);
    if (!refresh && cached && cached.expires > Date.now()) return cached.items;
    ready.delete(key);
    let flight = pending.get(key);
    if (!flight) {
      const controller = new AbortController();
      const result = load({ token, context, namespace, signal: controller.signal }).then(items => {
        controller.signal.throwIfAborted();
        if (ready.size >= capacity) ready.delete(ready.keys().next().value!);
        ready.set(key, { items, expires: Date.now() + ttl });
        return items;
      }).finally(() => {
        if (pending.get(key)?.controller === controller) pending.delete(key);
      });
      flight = { controller, result, readers: 0 };
      pending.set(key, flight);
    }
    const shared = flight;
    shared.readers++;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      if (--shared.readers === 0 && pending.get(key) === shared) {
        pending.delete(key);
        shared.controller.abort();
      }
    };
    signal?.addEventListener("abort", release, { once: true });
    try {
      const items = await shared.result;
      signal?.throwIfAborted();
      return items;
    } finally {
      signal?.removeEventListener("abort", release);
      release();
    }
  };
}
export const namespaceBudgets = createBudgetCache();
