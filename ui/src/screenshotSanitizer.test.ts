import type { Route } from "@playwright/test";
import { expect, it, vi } from "vitest";
import { ApiSanitizer } from "../e2e/sanitizer";

// Exercise the interceptor, not Playwright setup or a running server.
async function intercept(sanitizer: ApiSanitizer, path: string, payload: unknown, type = "application/json") {
  const json = vi.fn(async () => {
    if (payload instanceof Error) throw payload;
    return payload;
  });
  const fetch = vi.fn(async (_options: { url: string }) => ({ json, status: () => 200,
    headers: () => ({ "content-type": type, "set-cookie": "fixture-cookie", "x-private": "fixture-header" }) }));
  const fulfill = vi.fn(async (_options: Parameters<Route["fulfill"]>[0]) => {});
  await sanitizer.handle({ request: () => ({ url: () => `https://ui.invalid${path}`, headers: () => ({}), postData: () => null }),
    fetch, fulfill } as unknown as Route, "https://backend.invalid");
  const reply = fulfill.mock.calls[0][0]!;
  return { reply, json, url: new URL(fetch.mock.calls[0][0].url) };
}

it.each([true, false])("keeps History legends, catalog, inventory and lookups consistent (History first: %s)", async historyFirst => {
  const sanitizer = new ApiSanitizer();
  const node = "fixture-worker", uid = "fixture-uid", ns = "all"; // also a safe severity series key
  const catalog = { nodes: [{ key: JSON.stringify([node, uid]), label: node }], namespaces: [{ key: ns, label: ns }],
    rules: [{ key: "fixture-rule", label: "fixture-rule" }], truncated: false };
  const points = [{ counts: { high: 1, medium: 0, low: 2 }, confirmedChanges: 3 }];
  const series = { totalScore: 3, changesScore: 3, points };
  const trend = { catalog, nodes: [{ ...catalog.nodes[0], ...series }], namespaces: [{ ...catalog.namespaces[0], ...series }],
    rules: [{ ...catalog.rules[0], ...series }], severity: [{ key: "all", label: "all", ...series }] };
  const read = async (path: string, payload: unknown) => JSON.parse(String((await intercept(sanitizer, path, payload)).reply.body));
  const list = async () => ({ node: (await read("/api/nodes", [{ name: node, uid }]))[0], ns: (await read("/api/namespaces", [{ name: ns }]))[0] });
  const before = historyFirst ? undefined : await list();
  const result = await read("/api/history/signal-trends", trend);
  const names = before ?? await list();
  expect(names.node.name).not.toBe(node); expect(names.node.uid).not.toBe(uid); expect(names.ns.name).not.toBe(ns);
  const safeCatalog = { ...catalog, nodes: [{ key: JSON.stringify([names.node.name, names.node.uid]), label: names.node.name }],
    namespaces: [{ key: names.ns.name, label: names.ns.name }] };
  expect(result).toEqual({ ...trend, catalog: safeCatalog, nodes: [{ ...safeCatalog.nodes[0], ...series }], namespaces: [{ ...safeCatalog.namespaces[0], ...series }] });
  expect(await read("/api/history/inventory", catalog)).toEqual(safeCatalog);
  const params = new URLSearchParams({ node: result.nodes[0].key, namespace: result.namespaces[0].key });
  const { url } = await intercept(sanitizer, `/api/history/signal-trends?${params}`, {});
  expect(url.searchParams.get("node")).toBe(catalog.nodes[0].key); expect(url.searchParams.get("namespace")).toBe(ns);
});

it.each(["text/plain", "text/html; note=application/json", "", "application/json"])('blocks unsafe response (%j) without forwarding upstream data', async type => {
  const { reply, json } = await intercept(new ApiSanitizer(), "/api/nodes", new Error("fixture-body"), type);
  expect(json).toHaveBeenCalledTimes(type === "application/json" ? 1 : 0);
  expect(reply).toEqual({ status: 502, contentType: "application/json", body: JSON.stringify({ error: "Expected a JSON API response" }) });
});
