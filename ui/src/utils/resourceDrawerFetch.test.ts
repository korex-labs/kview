import { describe, expect, it, vi } from "vitest";
import { fetchClusterResourceDetailWithWarnings, fetchNamespacedResourceDetailWithWarnings } from "./resourceDrawerFetch";

describe("resource drawer fetch helpers", () => {
  it.each(["fixture-context", ""])("binds both requests to explicit context %j and the same abort signal", async (contextName) => {
    const apiGetFn = vi.fn().mockResolvedValue({});
    const controller = new AbortController();
    await fetchNamespacedResourceDetailWithWarnings({ token: "token", namespace: "fixture-ns", resource: "services", name: "fixture-service", contextName, signal: controller.signal, apiGetFn });
    expect(apiGetFn).toHaveBeenCalledTimes(2);
    for (const [, token, options] of apiGetFn.mock.calls) {
      expect(token).toBe("token");
      expect(options).toEqual({ signal: controller.signal, headers: contextName ? { "X-Kview-Context": contextName } : undefined, useDefaultContext: false });
    }
  });

  it("binds PV detail and warning reads to the same context and cancellation", async () => {
    const apiGetFn = vi.fn().mockResolvedValue({});
    const signal = new AbortController().signal;
    await fetchClusterResourceDetailWithWarnings({ token: "t", resource: "persistentvolumes", name: "data", contextName: "fixture", signal, apiGetFn });
    const options = { headers: { "X-Kview-Context": "fixture" }, useDefaultContext: false, signal };
    expect(apiGetFn.mock.calls).toEqual([
      ["/api/persistentvolumes/data", "t", options], ["/api/persistentvolumes/data/events?limit=5&type=Warning", "t", options],
    ]);
  });

  it("fetches detail and warning events in parallel with encoded paths", async () => {
    const calls: string[] = [];
    const apiGetFn = async <T>(path: string): Promise<T> => {
      calls.push(path);
      if (path.endsWith("/events?limit=5&type=Warning")) {
        return {
          items: [{ type: "Warning", reason: "BackOff", message: "retrying", count: 2, firstSeen: 1, lastSeen: 2 }],
        } as T;
      }
      return {
        item: { name: "api" },
        detailSignals: [{ signalType: "pod_restart", severity: "warning" }],
      } as T;
    };

    const result = await fetchNamespacedResourceDetailWithWarnings<{ name: string }>({
      token: "token",
      namespace: "team/a",
      resource: "pods",
      name: "api 0",
      apiGetFn,
    });

    expect(calls).toEqual([
      "/api/namespaces/team%2Fa/pods/api%200",
      "/api/namespaces/team%2Fa/pods/api%200/events?limit=5&type=Warning",
    ]);
    expect(result.item).toEqual({ name: "api" });
    expect(result.detailSignals).toHaveLength(1);
    expect(result.warningEvents).toHaveLength(1);
  });

  it("normalizes absent optional arrays", async () => {
    const responses: unknown[] = [{ item: { name: "api" } }, {}];
    const apiGetFn = async <T>(): Promise<T> => responses.shift() as T;

    const result = await fetchNamespacedResourceDetailWithWarnings<{ name: string }>({
      token: "token",
      namespace: "default",
      resource: "jobs",
      name: "api",
      apiGetFn,
    });

    expect(result.detailSignals).toEqual([]);
    expect(result.warningEvents).toEqual([]);
  });

  it("fetches cluster-scoped details with encoded paths", async () => {
    const calls: string[] = [];
    const apiGetFn = async <T>(path: string): Promise<T> => {
      calls.push(path);
      return path.endsWith("/events?limit=5&type=Warning")
        ? ({ items: [] } as T)
        : ({ item: { name: "reader/admin" } } as T);
    };

    const result = await fetchClusterResourceDetailWithWarnings<{ name: string }>({
      token: "token",
      resource: "clusterroles",
      name: "reader/admin",
      apiGetFn,
    });

    expect(calls).toEqual([
      "/api/clusterroles/reader%2Fadmin",
      "/api/clusterroles/reader%2Fadmin/events?limit=5&type=Warning",
    ]);
    expect(result.item).toEqual({ name: "reader/admin" });
  });
});
