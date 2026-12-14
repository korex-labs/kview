// @vitest-environment jsdom
import React from "react";
import { createTheme, getContrastRatio, ThemeProvider } from "@mui/material/styles";
import { resourceMapColors } from "./resourceMapColors";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { apiGet, apiGetWithContext } from "../../api";
import { ActiveContextProvider } from "../../activeContext";
import type { ApiResourceIdentity, ResourceMapResponse } from "../../types/api";
import ResourceMapPanel, { historicalReplicaSetNodeIDs, ResourceMapSvg, summarizeResourceMapEvidence } from "./ResourceMapPanel";

vi.mock("../../api", () => ({ apiGet: vi.fn(), apiGetWithContext: vi.fn() }));
const identity: ApiResourceIdentity = { group: "apps", version: "v1", resource: "deployments", kind: "Deployment", scope: "namespaced", namespace: "prod", name: "api" };
const descriptors: Record<string, Pick<ApiResourceIdentity, "group" | "version" | "kind" | "scope">> = {
  pods: { group: "", version: "v1", kind: "Pod", scope: "namespaced" },
  deployments: { group: "apps", version: "v1", kind: "Deployment", scope: "namespaced" },
  namespaces: { group: "", version: "v1", kind: "Namespace", scope: "cluster" },
};
const node = (id: string, kind: string, name: string, direction: "current" | "parent" | "child" | "both", depth: number, resource: string) => {
  const descriptor = descriptors[resource] || { group: "", version: "v1", kind, scope: "namespaced" as const };
  return { id, identity: { ...identity, ...descriptor, kind, name, resource, namespace: descriptor.scope === "cluster" ? "" : identity.namespace }, direction, depth, availability: "present" as const, navigable: true, current: direction === "current" };
};
const response: ResourceMapResponse = {
  active: "ctx", targetId: "target", target: { id: "target", requested: identity, identity, resolved: true, availability: "present", navigable: true },
  nodes: [node("child", "Pod", "api-abc", "child", 1, "pods"), node("target", "Deployment", "api", "current", 0, "deployments"), node("parent", "Namespace", "prod", "parent", 1, "namespaces")],
  edges: [{ id: "e1", from: "parent", to: "target", type: "namespace", source: { type: "kubernetes", fieldPath: "metadata.namespace" }, evidence: { description: "namespace membership" }, confidence: "exact", resolved: true }, { id: "e2", from: "target", to: "child", type: "owner", source: { type: "kubernetes" }, confidence: "high", resolved: true }],
  coverage: { coverage: "full", completeness: "complete", families: {} }, truncated: false,
  limits: { depth: 2, maxNodes: 100, maxEdges: 200, maxScanRecords: 50000 },
  cache: { freshness: "hot", snapshotsPresent: 2, snapshotsMissing: 0, scannedRecords: 3, totalNodes: 3, returnedNodes: 3, totalEdges: 2, returnedEdges: 2 },
};

class ResizeObserverMock {
  private readonly callback: ResizeObserverCallback;
  constructor(callback: ResizeObserverCallback) { this.callback = callback; }
  observe(target: Element) {
    this.callback([{ target, contentRect: target.getBoundingClientRect() } as ResizeObserverEntry], this as unknown as ResizeObserver);
  }
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal("ResizeObserver", ResizeObserverMock);
class DOMMatrixReadOnlyMock { readonly m22 = 1; }
vi.stubGlobal("DOMMatrixReadOnly", DOMMatrixReadOnlyMock);
Object.defineProperty(HTMLElement.prototype, "getBoundingClientRect", {
  configurable: true,
  value() {
    return { x: 0, y: 0, width: 900, height: 600, top: 0, left: 0, right: 900, bottom: 600, toJSON: () => ({}) };
  },
});

beforeAll(async () => { await import("./ResourceMapGraph"); });

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("ResourceMapPanel", () => {
  it.each(["light", "dark"] as const)("%s: shares an opaque canvas/card/control palette without additional reads", async (mode) => {
    const theme = createTheme({ palette: { mode } });
    const colors = resourceMapColors(theme);
    render(<ThemeProvider theme={theme}><ResourceMapSvg response={response} onOpenResource={vi.fn()} /></ThemeProvider>);
    const region = await screen.findByRole("region", { name: "Resource relationship map" });
    const flow = region.querySelector<HTMLElement>(".react-flow")!;
    expect(flow.classList.contains(mode)).toBe(true);
    expect(getComputedStyle(region).backgroundColor).toBe(colors.canvas);
    expect(getComputedStyle(flow).backgroundColor).toBe(colors.canvas);
    const card = await screen.findByRole("button", { name: "Pod: api-abc" });
    expect(getComputedStyle(card).backgroundColor).toBe(resourceMapColors(theme, "pods").fill);
    expect(getComputedStyle(card).backgroundColor).not.toBe(getComputedStyle(flow).backgroundColor);
    const controls = region.querySelectorAll<HTMLElement>(".react-flow__controls-button");
    expect(controls.length).toBeGreaterThan(0);
    for (const control of controls) {
      const style = getComputedStyle(control);
      expect(style.backgroundColor).toBe(colors.fill);
      expect(getContrastRatio(style.color, style.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    }
    expect(apiGet).not.toHaveBeenCalled();
    expect(apiGetWithContext).not.toHaveBeenCalled();
  });

  it("updates the mounted graph when the active MUI theme changes", async () => {
    const open = vi.fn();
    const map = (mode: "light" | "dark") => (
      <ThemeProvider theme={createTheme({ palette: { mode } })}>
        <ResourceMapSvg response={response} onOpenResource={open} />
      </ThemeProvider>
    );
    const view = render(map("light"));
    const region = await screen.findByRole("region", { name: "Resource relationship map" });
    const flow = region.querySelector<HTMLElement>(".react-flow")!;
    for (const mode of ["dark", "light"] as const) {
      view.rerender(map(mode));
      expect(region.querySelector(".react-flow")).toBe(flow);
      expect(flow.classList.contains(mode)).toBe(true);
      expect(flow.classList.contains(mode === "dark" ? "light" : "dark")).toBe(false);
    }
    expect(apiGet).not.toHaveBeenCalled();
    expect(apiGetWithContext).not.toHaveBeenCalled();
  });

  it("collapses direct zero-replica rollout history while preserving current and unknown ReplicaSets", async () => {
    const current = { ...node("rs-current", "ReplicaSet", "api-current", "child", 1, "replicasets"), replicaSet: { revision: 10, desired: 0, ready: 0 } };
    const oldOne = { ...node("rs-old-1", "ReplicaSet", "api-old-1", "child", 1, "replicasets"), replicaSet: { revision: 1, desired: 0, ready: 0 } };
    const oldTwo = { ...node("rs-old-2", "ReplicaSet", "api-old-2", "child", 1, "replicasets"), replicaSet: { revision: 2, desired: 0, ready: 0 } };
    const unknown = node("rs-unknown", "ReplicaSet", "api-unknown", "child", 1, "replicasets");
    const terminatingPod = node("old-pod", "Pod", "api-old-1-terminating", "child", 2, "pods");
    const rollout: ResourceMapResponse = {
      ...response,
      nodes: [response.nodes[1], current, oldOne, oldTwo, unknown, terminatingPod],
      edges: [
        ...[current, oldOne, oldTwo, unknown].map((replicaSet, index) => ({ id: `owner-${index}`, from: response.targetId, to: replicaSet.id, type: "owner" as const, source: { type: "kubernetes" as const, fieldPath: "metadata.ownerReferences" }, evidence: { description: "ownerReference" }, confidence: "exact" as const, resolved: true })),
        { id: "owner-pod", from: oldOne.id, to: terminatingPod.id, type: "owner", source: { type: "kubernetes", fieldPath: "metadata.ownerReferences" }, evidence: { description: "ownerReference" }, confidence: "exact", resolved: true },
      ],
    };

    expect(historicalReplicaSetNodeIDs(rollout)).toEqual(["rs-old-1", "rs-old-2"]);
    expect(historicalReplicaSetNodeIDs({
      ...rollout,
      nodes: rollout.nodes.filter((candidate) => candidate.id !== oldTwo.id),
      edges: rollout.edges.filter((edge) => edge.from !== oldTwo.id && edge.to !== oldTwo.id),
    })).toEqual([]);
    render(<ResourceMapSvg response={rollout} onOpenResource={vi.fn()} />);
    expect(await screen.findByRole("button", { name: "ReplicaSet: api-current, revision 10, desired 0, ready 0" }, { timeout: 5_000 })).toBeTruthy();
    expect(screen.getByRole("button", { name: "ReplicaSet: api-unknown" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "ReplicaSet: api-old-1, revision 1, desired 0, ready 0" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Pod: api-old-1-terminating" })).toBeNull();
    expect(screen.getByText("2 zero-replica historical ReplicaSets hidden")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Show history" }));
    expect(screen.getByRole("button", { name: "ReplicaSet: api-old-1, revision 1, desired 0, ready 0" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Pod: api-old-1-terminating" })).toBeTruthy();
    expect(screen.getByText("ReplicaSet · rev 1")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Hide history" }));
    expect(screen.queryByRole("button", { name: "ReplicaSet: api-old-1, revision 1, desired 0, ready 0" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Pod: api-old-1-terminating" })).toBeNull();
  });

  it("collapses and groups repeated relationship evidence", () => {
    const repeated = Array.from({ length: 4 }, (_, index) => ({ ...response.edges[0], id: `namespace-${index}` }));
    const summaries = summarizeResourceMapEvidence(repeated);
    expect(summaries).toHaveLength(1);
    expect(summaries[0].count).toBe(4);
    const view = render(<ResourceMapSvg response={{ ...response, edges: repeated }} onOpenResource={vi.fn()} />);
    expect(view.container.querySelector("details")?.hasAttribute("open")).toBe(false);
    expect(screen.getByText("Relationship details (4 edges · 1 evidence patterns)")).toBeTruthy();
    expect(screen.getByText("×4")).toBeTruthy();
  });

  it("explains full node identity on hover", async () => {
    render(<ResourceMapSvg response={response} onOpenResource={vi.fn()} />);
    const child = await screen.findByRole("button", { name: "Pod: api-abc" });
    fireEvent.mouseOver(child);
    expect(await screen.findByText("Child or dependant · depth 1")).toBeTruthy();
    expect(screen.getByText("Pod prod/api-abc")).toBeTruthy();
  });

  it("explains full node identity on keyboard focus", async () => {
    render(<ResourceMapSvg response={response} onOpenResource={vi.fn()} />);
    const child = await screen.findByRole("button", { name: "Pod: api-abc" });
    fireEvent.keyDown(document, { key: "Tab" });
    child.focus();
    expect(document.activeElement).toBe(child);
    expect(await screen.findByText("Child or dependant · depth 1")).toBeTruthy();
  });

  it("keeps graph nodes pointer-enabled and opens only supported navigable resources", async () => {
    const open = vi.fn();
    const unsupported = { ...response.nodes[0], id: "unsupported", identity: { ...identity, group: "", resource: "widgets", kind: "Widget", name: "api-abc" } };
    render(<ResourceMapSvg response={{ ...response, nodes: [...response.nodes, unsupported] }} onOpenResource={open} />);
    const childButton = await screen.findByRole("button", { name: "Pod: api-abc" });
    expect(childButton.tagName).toBe("BUTTON");
    fireEvent.click(childButton, { detail: 0 });
    expect(open).toHaveBeenCalledTimes(1);
    const childNode = screen.getByTestId("rf__node-child");
    expect(childNode.style.pointerEvents).not.toBe("none");
    fireEvent.click(childNode);
    expect(open).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: "Namespace: prod" }));
    fireEvent.click(screen.getByRole("button", { name: "Namespace: prod" }));
    fireEvent.click(screen.getByRole("button", { name: "Deployment: api" }));
    fireEvent.click(screen.getByRole("button", { name: "Widget: api-abc" }));
    expect(open).toHaveBeenCalledTimes(4);
    expect(screen.getByRole("button", { name: "Widget: api-abc" }).getAttribute("aria-disabled")).toBe("true");
  });

  it("zooms the graph with the mouse wheel", async () => {
    render(<ResourceMapSvg response={response} onOpenResource={vi.fn()} />);
    const region = await screen.findByRole("region", { name: "Resource relationship map" });
    const viewport = region.querySelector<HTMLElement>(".react-flow__viewport");
    const pane = region.querySelector<HTMLElement>(".react-flow__pane");
    expect(viewport).toBeTruthy();
    expect(pane).toBeTruthy();
    const before = viewport?.style.transform;
    fireEvent.wheel(pane!, { deltaY: -120, deltaMode: 0, clientX: 450, clientY: 300 });
    await waitFor(() => expect(viewport?.style.transform).not.toBe(before));
  });

  it("fetches the strict depth-2 query lazily and renders partial/truncated status", async () => {
    vi.mocked(apiGet).mockResolvedValue({ ...response, coverage: { coverage: "partial", completeness: "partial", families: {} }, cache: { ...response.cache, freshness: "unknown" }, truncated: true, truncationReasons: ["node limit"] });
    render(<ActiveContextProvider value="ctx"><ResourceMapPanel identity={identity} token="token" onOpenResource={vi.fn()} /></ActiveContextProvider>);
    expect(screen.getByLabelText("Loading resource map")).toBeTruthy();
    const warning = await screen.findByText(/Relationship coverage is partial/);
    const owner = warning.closest(".kview-native-scrollbar")!;
    expect(owner).not.toBeNull();
    expect(getComputedStyle(owner).overflow).toBe("auto");
    const graph = await screen.findByRole("region", { name: "Resource relationship map" });
    expect(graph.classList.contains("kview-native-scrollbar")).toBe(false);
    expect(graph.querySelector(".kview-native-scrollbar")).toBeNull();
    expect(screen.queryByText("partial coverage")).toBeNull();
    expect(screen.queryByText("unknown cache")).toBeNull();
    expect(screen.getByText("3/3 nodes · 2/2 edges")).toBeTruthy();
    expect(screen.getByText(/Map truncated at API limits: node limit/)).toBeTruthy();
    expect(vi.mocked(apiGet).mock.calls[0][0]).toBe("/api/dataplane/resource-map?group=apps&version=v1&resource=deployments&kind=Deployment&scope=namespaced&namespace=prod&name=api&depth=2");
    expect(vi.mocked(apiGet).mock.calls[0][2]?.signal).toBeInstanceOf(AbortSignal);
  });

  it("opens one exact-context explanation lazily from the loaded map projection", async () => {
    vi.mocked(apiGet).mockResolvedValue(response);
    vi.mocked(apiGetWithContext).mockResolvedValue({ active: "ctx", item: { loaded: false, observers: [] } });
    render(<ActiveContextProvider value="ctx"><ResourceMapPanel identity={identity} token="token" onOpenResource={vi.fn()} /></ActiveContextProvider>);

    await screen.findByRole("region", { name: "Resource relationship map" });
    expect(apiGetWithContext).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Explain" }));

    expect(await screen.findByText("Relationship projection")).toBeTruthy();
    expect(screen.getByText("Map cache")).toBeTruthy();
    await waitFor(() => expect(apiGetWithContext).toHaveBeenCalledTimes(1));
    expect(vi.mocked(apiGetWithContext).mock.calls[0].slice(0, 3)).toEqual([
      "/api/dataplane/explanation",
      "token",
      "ctx",
    ]);
    expect(vi.mocked(apiGetWithContext).mock.calls[0][3]?.signal).toBeInstanceOf(AbortSignal);
  });

  it("retries the same map and does not claim absence on incomplete coverage", async () => {
    vi.mocked(apiGet).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({
      ...response, nodes: response.nodes.slice(0, 1), edges: [], truncated: true,
    });
    render(<ActiveContextProvider value="ctx"><ResourceMapPanel identity={identity} token="token" onOpenResource={vi.fn()} /></ActiveContextProvider>);
    fireEvent.click(await screen.findByRole("button", { name: "Retry map" }));
    await screen.findByText(/The available data is incomplete/);
    expect(screen.queryByText(/Use the graph controls/)).toBeNull();
    expect(screen.queryByText("Retry map")).toBeNull();
    expect(apiGet).toHaveBeenCalledTimes(2);
    const calls = vi.mocked(apiGet).mock.calls;
    expect(calls[1].slice(0, 2)).toEqual(calls[0].slice(0, 2));
  });

  it("shows errors and aborts stale requests on identity change", async () => {
    vi.mocked(apiGet).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(response);
    const view = render(<ActiveContextProvider value="ctx"><ResourceMapPanel identity={identity} token="token" onOpenResource={vi.fn()} /></ActiveContextProvider>);
    await screen.findByText(/Resource Map is unavailable/);
    expect(screen.queryByText(/offline/)).toBeNull();
    view.rerender(<ActiveContextProvider value="ctx"><ResourceMapPanel identity={{ ...identity, name: "other" }} token="token" onOpenResource={vi.fn()} /></ActiveContextProvider>);
    await waitFor(() => expect(vi.mocked(apiGet)).toHaveBeenCalledTimes(2));
    expect(vi.mocked(apiGet).mock.calls[0][2]?.signal?.aborted).toBe(true);
  });


  it("does not fetch without authentication", async () => {
    render(<ActiveContextProvider value="ctx"><ResourceMapPanel identity={identity} token="" onOpenResource={vi.fn()} /></ActiveContextProvider>);
    await screen.findByText(/Authentication is unavailable/);
    expect(apiGet).not.toHaveBeenCalled();
  });

  it("aborts and refetches when the active context changes", async () => {
    vi.mocked(apiGet).mockResolvedValue(response);
    const view = render(<ActiveContextProvider value="ctx"><ResourceMapPanel identity={identity} token="token" onOpenResource={vi.fn()} /></ActiveContextProvider>);
    await screen.findByRole("region", { name: "Resource relationship map" });
    const firstSignal = vi.mocked(apiGet).mock.calls[0][2]?.signal;
    view.rerender(<ActiveContextProvider value="ctx-2"><ResourceMapPanel identity={identity} token="token" onOpenResource={vi.fn()} /></ActiveContextProvider>);
    await waitFor(() => expect(apiGet).toHaveBeenCalledTimes(2));
    expect(firstSignal?.aborted).toBe(true);
  });

  it("does not fetch or render server-owned context data before context bootstrap", async () => {
    render(<ActiveContextProvider value=""><ResourceMapPanel identity={identity} token="token" onOpenResource={vi.fn()} /></ActiveContextProvider>);
    await screen.findByText(/Select an active cluster context/);
    expect(apiGet).not.toHaveBeenCalled();
    expect(screen.queryByRole("region", { name: "Resource relationship map" })).toBeNull();
  });

  it("does not expose Kubernetes labels in the map node contract", () => {
    expect("labels" in response.nodes[0]).toBe(false);
  });
});
