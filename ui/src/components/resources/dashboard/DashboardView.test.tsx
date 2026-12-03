// @vitest-environment jsdom

import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import DashboardView from "./DashboardView";
import { readFileSync } from "node:fs";
import { ActiveContextProvider } from "../../../activeContext";
import { notifyStatus } from "../../../connectionState";
import { UserSettingsProvider } from "../../../settingsContext";
import type { ApiDashboardClusterResponse } from "../../../types/api";
import { dispatchSignalSuppressionsChanged } from "../../../signalSuppressions";
import { queryFromTrendURL, trendFixture } from "./signalTrends.testFixtures";
import { trendWindow } from "./signalTrends";

const themeCss = readFileSync("src/styles/theme.css", "utf8");
const apiGet = vi.fn();

vi.mock("../../../api", () => ({
  apiGet: (...args: unknown[]) => apiGet(...args),
  apiGetWithContext: (...args: unknown[]) => apiGet(...args),
  apiPost: (...args: unknown[]) => apiGet(...args),
}));

vi.mock("./DashboardSignalsPanel", () => ({
  default: (props: {
    signalFilter: string;
    signalFilters: string[];
    facetsStale: boolean;
    onSignalsQueryChange: (query: string) => void;
    signalPanel?: { total?: number };
    signalsQuery: string;
    signalsSort: string;
    signalsRowsPerPage: number;
  }) => (
    <div>
      Signals panel
      <input aria-label="Dashboard query" value={props.signalsQuery} onChange={e => props.onSignalsQueryChange(e.target.value)} />
      <span data-testid="facet-state">{props.facetsStale ? "stale" : props.signalPanel?.total}</span>
      <span data-testid="dashboard-signal-state">
        {JSON.stringify({
          signalFilter: props.signalFilter,
          signalFilters: props.signalFilters,
          signalsQuery: props.signalsQuery,
          signalsSort: props.signalsSort,
          signalsRowsPerPage: props.signalsRowsPerPage,
        })}
      </span>
    </div>
  ),
}));

function dashboardResponse(): ApiDashboardClusterResponse {
  return {
    item: {
      plane: {
        profile: "balanced",
        discoveryMode: "auto",
        activationMode: "auto",
        profilesImplemented: [],
        discoveryImplemented: [],
        scope: { namespaces: "all", resourceKinds: "core" },
      },
      visibility: {
        namespaces: {
          total: 1,
          unhealthy: 0,
          freshness: "unknown",
          coverage: "unknown",
          degradation: "none",
          completeness: "unknown",
          state: "empty",
          observerState: "starting",
        },
        nodes: {
          total: 0,
          freshness: "unknown",
          coverage: "unknown",
          degradation: "none",
          completeness: "unknown",
          state: "empty",
          observerState: "not_loaded",
        },
      },
      coverage: {
        visibleNamespaces: 1,
        listOnlyNamespaces: 1,
        detailEnrichedNamespaces: 0,
        relatedEnrichedNamespaces: 0,
        awaitingRelatedRowProjection: 0,
        rowProjectionCachedNamespaces: 0,
        resourceTotalsCompleteness: "unknown",
        namespacesInResourceTotals: 0,
      },
      resources: {
        pods: 0,
        deployments: 0,
        daemonSets: 0,
        statefulSets: 0,
        replicaSets: 0,
        jobs: 0,
        cronJobs: 0,
        horizontalPodAutoscalers: 0,
        services: 0,
        ingresses: 0,
        persistentVolumeClaims: 0,
        configMaps: 0,
        secrets: 0,
        serviceAccounts: 0,
        roles: 0,
        roleBindings: 0,
        helmReleases: 0,
        customResources: 0,
        resourceQuotas: 0,
        limitRanges: 0,
        totalNamespaces: 1,
      },
      signals: {
        total: 0,
        high: 0,
        medium: 0,
        low: 0,
        emptyNamespaces: 0,
        stuckHelmReleases: 0,
        abnormalJobs: 0,
        abnormalCronJobs: 0,
        emptyConfigMaps: 0,
        emptySecrets: 0,
        potentiallyUnusedPVCs: 0,
        potentiallyUnusedServiceAccounts: 0,
        quotaWarnings: 0,
        podRestartSignals: 0,
        workloadWarnings: 0,
        serviceWarnings: 0,
        ingressWarnings: 0,
        pvcWarnings: 0,
        roleWarnings: 0,
        roleBindingWarnings: 0,
        hpaWarnings: 0,
        containerNearLimit: 0,
        nodeResourcePressure: 0,
        itemsTotal: 0,
        itemsOffset: 0,
        itemsLimit: 10,
      },
      derived: {
        nodes: {
          meta: {
            source: "cache",
            coverage: "unknown",
            completeness: "unknown",
            namespacesScope: 1,
          },
          total: 0,
          pods: 0,
          elevatedRestartPods: 0,
          problematicPods: 0,
        },
        helmCharts: {
          meta: {
            source: "cache",
            coverage: "unknown",
            completeness: "unknown",
            namespacesScope: 1,
          },
          total: 0,
        },
      },
      dataplane: {
        uptimeSec: 0,
        requests: { total: 0, freshHits: 0, misses: 0, fetches: 0, errors: 0, hitRatio: 0, fetchRatio: 0 },
        traffic: {
          requestsPerMin: 0,
          liveBytesPerMin: 0,
          avgBytesPerFetch: 0,
          hydratedBytes: 0,
          liveBytes: 0,
        },
        cache: { currentBytes: 0, snapshotsStored: 0, avgBytesPerSnapshot: 0 },
        execution: { runs: 0, avgRunMs: 0, maxRunMs: 0, preemptions: 0 },
        sources: [],
      },
    },
  };
}

function readyDashboardResponse(): ApiDashboardClusterResponse {
  const res = dashboardResponse();
  if (res.item) {
    res.item.visibility.namespaces.state = "ready";
    res.item.visibility.namespaces.observerState = "ready";
    res.item.coverage.resourceTotalsCompleteness = "complete";
    res.item.coverage.namespacesInResourceTotals = 1;
    res.item.resources.pods = 1;
  }
  return res;
}

function coldContextSwitchDashboardResponse(): ApiDashboardClusterResponse {
  const res = dashboardResponse();
  if (res.item) {
    res.item.visibility.namespaces.total = 0;
    res.item.visibility.namespaces.observerState = "ready";
    res.item.coverage.visibleNamespaces = 0;
    res.item.coverage.listOnlyNamespaces = 0;
    res.item.resources.totalNamespaces = 0;
  }
  return res;
}

function dashboardElement(context = "") {
  return (
    <ActiveContextProvider value={context}>
      <style>{themeCss}</style>
      <UserSettingsProvider>
        <DashboardView token="test-token" />
      </UserSettingsProvider>
    </ActiveContextProvider>
  );
}

function renderDashboard(context = "") {
  return render(dashboardElement(context));
}

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  apiGet.mockReset();
  notifyStatus({
    ok: true,
    activeContext: "",
    backend: { ok: true },
    cluster: { ok: true, context: "" },
    checkedAt: new Date(0).toISOString(),
  });
});

describe("DashboardView warmup loading", () => {
  it.each([
    ["High", "high"],
    ["Pending pods", "signal:synthetic_rule"],
    ["synthetic-apps", "namespace:synthetic-apps"],
    ["synthetic-worker", `node:${encodeURIComponent('["synthetic-worker","synthetic-uid"]')}`],
  ])("drills from %s into current Signals and restores the previous search on Back", async (label, filter) => {
    apiGet.mockImplementation(async (path: string, _token: string, context: string) => {
      if (path.startsWith("/api/history/signal-trends?")) return trendFixture(queryFromTrendURL(path, context));
      if (path === "/api/history/inventory") return { context, rules: [], nodes: [], namespaces: [], truncated: false };
      if (path === "/api/dataplane/signals/catalog") return { active: context, items: [{ type: "synthetic_rule", label: "Pending pods" }] };
      return readyDashboardResponse();
    });
    sessionStorage.setItem("kview:savedResourceView:pending", JSON.stringify({
      id: "origin-view", name: "Pod signals", viewType: "dashboard", context: "synthetic-context", resource: "pods",
      namespace: "", filter: "", sortModel: [], columnVisibilityModel: {}, columnWidths: {},
      dashboardSnapshot: { signalFilter: "kind:Pod", signalFilters: ["kind:Pod"], signalsQuery: "", signalsSort: "last_seen_desc", signalsRowsPerPage: 25 },
    }));
    const requests = () => apiGet.mock.calls.filter(([path]) => path.startsWith("/api/dashboard/signals?"))
      .map(([path]) => new URL(path, "http://localhost").searchParams);
    renderDashboard("synthetic-context");
    fireEvent.change(await screen.findByLabelText("Dashboard query"), { target: { value: "previous search" } });
    await waitFor(() => expect(requests().pop()?.get("signalsQ")).toBe("previous search"));
    const previous = requests().pop()!;
    expect(previous.get("signalsFilter")).toBe("kind:Pod");
    const origin = previous.toString();
    const before = requests().length;
    const history = screen.getByRole("tab", { name: "History" });
    const signals = screen.getByRole("tab", { name: "Signals" });
    fireEvent.click(history);
    fireEvent.click(await screen.findByLabelText(`${label}: current actions`));
    fireEvent.click(screen.getByRole("menuitem", { name: "View current signals" }));
    await waitFor(() => expect(requests().slice(before).map(p => [p.get("signalsFilter"), p.get("signalsQ"), p.get("signalsOffset")]))
      .toEqual([[filter, "", "0"]]));
    expect(signals.getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByRole("button", { name: "Back to History" })).toBeNull();
    fireEvent.click(history);
    expect(history.getAttribute("aria-selected")).toBe("true");
    fireEvent.click(signals);
    await waitFor(() => expect(requests().pop()?.toString()).toBe(origin));
    expect((screen.getByLabelText("Dashboard query") as HTMLInputElement).value).toBe("previous search");
    expect(screen.queryByRole("button", { name: "Back to History" })).toBeNull();
  });
  it("keeps real history independent of live dashboard polling and binds requests to context", async () => {
    localStorage.setItem("kview:dashboardTab:v1", "history");
    apiGet.mockImplementation((path: string, _token: string, context: string) => {
      if (path === "/api/history/inventory") return Promise.resolve({ context, rules: [], nodes: [], namespaces: [], truncated: false });
      if (path === "/api/dataplane/signals/catalog") return Promise.resolve({ active: context, items: [] });
      if (path.startsWith("/api/history/signal-trends")) return Promise.reject({ status: 409 });
      return Promise.resolve(readyDashboardResponse());
    });
    const view = renderDashboard("synthetic-active-a");
    const tabStrip = screen.getByRole("tablist").closest(".MuiTabs-root")!;
    const scrollSlots = Array.from(tabStrip.querySelectorAll(".MuiTabs-scrollButtons"));
    expect(scrollSlots).toHaveLength(2);
    for (const slot of scrollSlots) {
      expect(getComputedStyle(slot).width).toBe("32px");
      expect(getComputedStyle(slot).flexShrink).toBe("0");
      expect(getComputedStyle(slot).display).not.toBe("none");
    }
    const scrollPane = tabStrip.parentElement!;
    expect(scrollPane.classList.contains("kview-native-scrollbar")).toBe(true);
    expect(getComputedStyle(scrollPane).overflowY).toBe("auto");
    expect(getComputedStyle(scrollPane).overflowX).toBe("hidden");
    expect(getComputedStyle(scrollPane).scrollbarWidth).toBe("auto");
    // jsdom 30 miscomputes scrollbar-color (even `auto`); pair mounted
    // selector-boundary checks with the CSSOM declarations in nativeScrollbars.
    const resetSelector = ".kview-native-scrollbar :not(.kview-native-scrollbar)";
    expect(tabStrip.matches(resetSelector)).toBe(true);
    expect(scrollPane.matches(resetSelector)).toBe(false);
    expect(getComputedStyle(scrollPane).scrollbarGutter).toBe("stable");
    expect(screen.getByRole("tab", { name: "History" }).getAttribute("aria-selected")).toBe("true");
    await screen.findByText(/Signal history is off/);
    expect(screen.getByRole("heading", { name: "Cluster dashboard" })).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "History mode" })).toBeNull();
    // Enumerate History's trend, catalog and inventory reads plus Dashboard's
    // independent metrics-capability read; reject extra requests or live dashboard data.
    const window = trendWindow(1);
    const signalPath = `/api/history/signal-trends?${new URLSearchParams({ ...window, rulesMode: "topSignals10", nodesMode: "topSignals10", namespacesMode: "topSignals10" })}`;
    const expectedCalls = [
      [signalPath, "test-token", "synthetic-active-a"],
      ["/api/dataplane/signals/catalog", "test-token", "synthetic-active-a"],
      ["/api/history/inventory", "test-token", "synthetic-active-a"],
      ["/api/dataplane/metrics/status", "test-token", "synthetic-active-a"],
    ];
    expect(apiGet.mock.calls.map(call => call.slice(0, 3))).toEqual(expectedCalls);
    expect(apiGet.mock.calls.filter(call => String(call[0]).startsWith("/api/dashboard/"))).toHaveLength(0);
    view.rerender(dashboardElement("synthetic-active-b"));
    await screen.findByText(/Signal history is off/);
    expect(apiGet.mock.calls.filter(call => String(call[0]).startsWith("/api/history/signal-trends")).map(call => call.slice(1, 3))).toEqual([
      ["test-token", "synthetic-active-a"],
      ["test-token", "synthetic-active-b"],
    ]);
    fireEvent.click(screen.getByRole("tab", { name: "Signals" }));
    expect(screen.getByRole("tablist").closest(".MuiTabs-root")).toBe(tabStrip);
    expect(Array.from(tabStrip.querySelectorAll(".MuiTabs-scrollButtons"))).toEqual(scrollSlots);
    await waitFor(() => expect(apiGet.mock.calls.some(call => String(call[0]).startsWith("/api/dashboard/signals"))).toBe(true));
    const historyCalls = apiGet.mock.calls.filter(call => String(call[0]).startsWith("/api/history")).length;
    vi.useFakeTimers();
    await act(async () => { vi.advanceTimersByTime(120_000); });
    expect(apiGet.mock.calls.filter(call => String(call[0]).startsWith("/api/history"))).toHaveLength(historyCalls);
    vi.useRealTimers();
    fireEvent.click(screen.getByRole("tab", { name: "History" }));
    await screen.findByText(/Signal history is off/);
    for (const name of ["Dataplane", "Signals", "History"]) {
      fireEvent.click(screen.getByRole("tab", { name }));
      expect(screen.getByRole("tab", { name }).getAttribute("aria-selected")).toBe("true");
      expect(screen.getByRole("tablist").closest(".MuiTabs-root")).toBe(tabStrip);
      expect(Array.from(tabStrip.querySelectorAll(".MuiTabs-scrollButtons"))).toEqual(scrollSlots);
      expect(tabStrip.parentElement).toBe(scrollPane);
      expect(getComputedStyle(scrollPane).scrollbarGutter).toBe("stable");
      for (const slot of scrollSlots) {
        expect(getComputedStyle(slot).width).toBe("32px");
        expect(getComputedStyle(slot).flexShrink).toBe("0");
        expect(getComputedStyle(slot).display).not.toBe("none");
      }
      await act(async () => {});
    }
  });

  it("applies the active signal view before the first dashboard render", async () => {
    localStorage.setItem("kview:dashboardSignalViewProfiles:v1", JSON.stringify({
      activeProfileId: "prod",
      definitions: [
        {
          id: "prod",
          name: "Prod",
          snapshot: {
            signalFilter: "severity:high",
            signalFilters: ["severity:high"],
            signalsQuery: "api",
            signalsSort: "last_seen_desc",
            signalsRowsPerPage: 25,
          },
          createdAt: 10,
          updatedAt: 20,
        },
      ],
    }));
    apiGet.mockResolvedValueOnce(readyDashboardResponse());

    renderDashboard();

    await waitFor(() => expect(apiGet).toHaveBeenCalled());
    expect(String(apiGet.mock.calls[0][0])).toContain("signalsFilter=severity%3Ahigh");
    expect(String(apiGet.mock.calls[0][0])).toContain("signalsQ=api");
    expect(String(apiGet.mock.calls[0][0])).toContain("signalsSort=last_seen_desc");
    expect(String(apiGet.mock.calls[0][0])).toContain("signalsLimit=25");
    await waitFor(() => expect(screen.queryByText("Loading...")).toBeNull());
    expect(screen.queryByText("Modified")).toBeNull();
    expect(JSON.parse(screen.getByTestId("dashboard-signal-state").textContent || "{}")).toEqual({
      signalFilter: "severity:high",
      signalFilters: ["severity:high"],
      signalsQuery: "api",
      signalsSort: "last_seen_desc",
      signalsRowsPerPage: 25,
    });
  }, 20_000);

  it("clears startup loading after deferred warmup retries commit data", async () => {
    apiGet
      .mockResolvedValueOnce(dashboardResponse())
      .mockResolvedValueOnce(dashboardResponse())
      .mockResolvedValueOnce(readyDashboardResponse());

    renderDashboard();

    expect(screen.getByText("Loading...")).toBeTruthy();
    await waitFor(() => expect(apiGet).toHaveBeenCalledTimes(1));

    await waitFor(() => expect(apiGet).toHaveBeenCalledTimes(2), { timeout: 4_000 });

    await waitFor(() => expect(apiGet).toHaveBeenCalledTimes(3), { timeout: 4_000 });

    await waitFor(() => expect(screen.queryByText("Loading...")).toBeNull());
    expect(screen.getByText("Signals panel")).toBeTruthy();
  }, 20_000);

  it("keeps loading for cold all-zero context switch responses", async () => {
    apiGet
      .mockResolvedValueOnce(coldContextSwitchDashboardResponse())
      .mockResolvedValueOnce(readyDashboardResponse());

    renderDashboard();

    expect(screen.getByText("Loading...")).toBeTruthy();
    await waitFor(() => expect(apiGet).toHaveBeenCalledTimes(1));
    expect(screen.queryByText("Signals panel")).toBeNull();

    await waitFor(() => expect(apiGet).toHaveBeenCalledTimes(2), { timeout: 4_000 });
    await waitFor(() => expect(screen.queryByText("Loading...")).toBeNull());
    expect(screen.getByText("Signals panel")).toBeTruthy();
  }, 20_000);
});

describe("DashboardView sections", () => {
  it("refetches the signals endpoint after a suppression change without changing the query state", async () => {
    apiGet.mockResolvedValue(readyDashboardResponse());
    renderDashboard();

    await waitFor(() => expect(apiGet).toHaveBeenCalledTimes(1));
    const firstPath = String(apiGet.mock.calls[0][0]);
    dispatchSignalSuppressionsChanged();

    await waitFor(() => expect(apiGet).toHaveBeenCalledTimes(2));
    expect(String(apiGet.mock.calls[1][0])).toBe(firstPath);
    expect(apiGet.mock.calls.every((call) => String(call[0]).startsWith("/api/dashboard/signals?"))).toBe(true);
  }, 20_000);

  it("loads only the active dashboard endpoint and reuses each tab cache", async () => {
    apiGet.mockResolvedValue(readyDashboardResponse());

    renderDashboard();

    const signalsPanel = document.getElementById("dashboard-panel-signals") as HTMLElement;
    const dataplanePanel = document.getElementById("dashboard-panel-dataplane") as HTMLElement;
    expect(signalsPanel).toBeTruthy();
    expect(dataplanePanel).toBeTruthy();
    expect(signalsPanel.hidden).toBe(false);
    expect(dataplanePanel.hidden).toBe(true);

    await waitFor(() => expect(screen.queryByText("Loading...")).toBeNull());
    expect(String(apiGet.mock.calls[0][0])).toContain("/api/dashboard/signals?");
    expect(screen.getByRole("tab", { name: "Signals" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("Signals panel")).toBeTruthy();
    expect(dataplanePanel.textContent).not.toContain("Known Resources");
    expect(screen.getByLabelText("Saved view")).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "Dataplane" }));

    await waitFor(() => expect(apiGet).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText("Loading...")).toBeNull());
    expect(String(apiGet.mock.calls[1][0])).toBe("/api/dashboard/dataplane");
    expect(screen.getByRole("tab", { name: "Dataplane" }).getAttribute("aria-selected")).toBe("true");
    expect(signalsPanel.hidden).toBe(true);
    expect(dataplanePanel.hidden).toBe(false);
    expect(screen.queryByLabelText("Saved view")).toBeNull();
    expect(screen.getByText("Known Resources")).toBeTruthy();
    expect(screen.getByText("Dataplane Stats")).toBeTruthy();
    expect(localStorage.getItem("kview:dashboardTab:v1")).toBe("dataplane");

    fireEvent.click(screen.getByRole("tab", { name: "Signals" }));

    expect(signalsPanel.hidden).toBe(false);
    expect(dataplanePanel.hidden).toBe(true);
    expect(screen.getByText("Signals panel")).toBeTruthy();
    expect(apiGet).toHaveBeenCalledTimes(2);
  }, 20_000);

  it("opens one exact-context explanation lazily from the loaded Dataplane tab", async () => {
    localStorage.setItem("kview:dashboardTab:v1", "dataplane");
    apiGet.mockImplementation((path: string) => path === "/api/dataplane/explanation"
      ? Promise.resolve({ active: "ctx", item: { loaded: false, observers: [] } })
      : Promise.resolve(readyDashboardResponse()));

    renderDashboard("ctx");

    await screen.findByText("Known Resources");
    expect(apiGet.mock.calls.filter((call) => call[0] === "/api/dataplane/explanation")).toHaveLength(0);
    expect(apiGet.mock.calls.filter((call) => call[0] === "/api/dashboard/dataplane")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Explain" }));

    expect(await screen.findByText("Dashboard visibility")).toBeTruthy();
    expect(screen.getByText("Dashboard coverage")).toBeTruthy();
    await waitFor(() => expect(apiGet.mock.calls.filter((call) => call[0] === "/api/dataplane/explanation")).toHaveLength(1));
    const explanationCall = apiGet.mock.calls.find((call) => call[0] === "/api/dataplane/explanation");
    expect(explanationCall?.slice(0, 3)).toEqual(["/api/dataplane/explanation", "test-token", "ctx"]);
    expect((explanationCall?.[3] as { signal?: AbortSignal } | undefined)?.signal).toBeInstanceOf(AbortSignal);
    expect(apiGet.mock.calls.filter((call) => call[0] === "/api/dashboard/dataplane")).toHaveLength(1);
  }, 20_000);

  it("does not render inactive-tab data after the context changes", async () => {
    apiGet.mockImplementation((...args: unknown[]) =>
      args.includes("new-context") ? new Promise(() => undefined) : Promise.resolve(readyDashboardResponse()),
    );

    const view = renderDashboard("old-context");
    await waitFor(() => expect(screen.getByText("Signals panel")).toBeTruthy());
    fireEvent.click(screen.getByRole("tab", { name: "Dataplane" }));
    await waitFor(() => expect(screen.getByText("Dataplane Stats")).toBeTruthy());

    view.rerender(dashboardElement("new-context"));
    await waitFor(() => expect(apiGet.mock.calls.some((call) =>
      call[0] === "/api/dashboard/dataplane" && call[2] === "new-context",
    )).toBe(true));
    fireEvent.click(screen.getByRole("tab", { name: "Signals" }));

    expect(screen.queryByText("Signals panel")).toBeNull();
    await waitFor(() => expect(apiGet.mock.calls.some((call) =>
      String(call[0]).startsWith("/api/dashboard/signals?") && call[2] === "new-context",
    )).toBe(true));
  }, 20_000);

  it("joins the original tab request during rapid tab switching", async () => {
    let resolveSignals!: (value: ApiDashboardClusterResponse) => void;
    const signalsPromise = new Promise<ApiDashboardClusterResponse>((resolve) => {
      resolveSignals = resolve;
    });
    apiGet
      .mockImplementationOnce(() => signalsPromise)
      .mockImplementationOnce(() => new Promise(() => undefined));

    renderDashboard();
    await waitFor(() => expect(apiGet).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("tab", { name: "Dataplane" }));
    await waitFor(() => expect(apiGet).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole("tab", { name: "Signals" }));

    expect(apiGet).toHaveBeenCalledTimes(2);
    resolveSignals(readyDashboardResponse());
    await waitFor(() => expect(screen.getByText("Signals panel")).toBeTruthy());
    expect(apiGet).toHaveBeenCalledTimes(2);
  }, 20_000);

  it("shows a tab-local error and retries an uncached load", async () => {
    apiGet
      .mockRejectedValueOnce(new Error("unavailable"))
      .mockResolvedValueOnce(readyDashboardResponse());

    renderDashboard();

    expect((await screen.findByRole("alert")).textContent).toContain("Failed to load dashboard signals.");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.getByText("Signals panel")).toBeTruthy());
    expect(apiGet).toHaveBeenCalledTimes(2);
  }, 20_000);

  it("restores the last selected dashboard section", async () => {
    localStorage.setItem("kview:dashboardTab:v1", "dataplane");
    apiGet.mockResolvedValue(readyDashboardResponse());

    renderDashboard();

    await waitFor(() => expect(screen.queryByText("Loading...")).toBeNull());
    expect(apiGet).toHaveBeenCalledTimes(1);
    expect(String(apiGet.mock.calls[0][0])).toBe("/api/dashboard/dataplane");
    expect(screen.getByRole("tab", { name: "Dataplane" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("Dataplane Stats")).toBeTruthy();
    expect((document.getElementById("dashboard-panel-signals") as HTMLElement).hidden).toBe(true);
    expect((document.getElementById("dashboard-panel-dataplane") as HTMLElement).hidden).toBe(false);
  }, 20_000);

  it("only enables facets from the latest narrowing request", async () => {
    const pending = new Map<string, (response: ApiDashboardClusterResponse) => void>();
    apiGet.mockImplementation((path: string) => {
      const query = new URL(path, "http://localhost").searchParams.get("signalsQ");
      return query ? new Promise(resolve => pending.set(query, resolve)) : Promise.resolve(readyDashboardResponse());
    });
    renderDashboard();
    const input = await screen.findByLabelText("Dashboard query");
    for (const query of ["api", "api-red"]) {
      fireEvent.change(input, { target: { value: query } });
      await waitFor(() => expect(pending.has(query)).toBe(true));
      expect(screen.getByTestId("facet-state").textContent).toBe("stale");
    }
    const latest = readyDashboardResponse();
    latest.item!.signals!.total = 7;
    await act(async () => pending.get("api-red")!(latest));
    expect(screen.getByTestId("facet-state").textContent).toBe("7");
    await act(async () => pending.get("api")!(readyDashboardResponse()));
    expect(screen.getByTestId("facet-state").textContent).toBe("7");
  });

  it.each([false, true])("opens a pending multi-filter Saved View with combined mode %s", async (combined) => {
    localStorage.setItem("kview:userSettings:v1", JSON.stringify({
      v: 2, appearance: { dashboardCombinedSignalFilters: combined },
    }));
    localStorage.setItem("kview:dashboardTab:v1", "dataplane");
    sessionStorage.setItem("kview:savedResourceView:pending", JSON.stringify({
      id: "pending-signals",
      name: "Pending signals",
      viewType: "dashboard",
      context: "",
      resource: "pods",
      namespace: "",
      filter: "",
      sortModel: [],
      columnVisibilityModel: {},
      columnWidths: {},
      dashboardSnapshot: {
        signalFilter: "kind:Pod",
        signalFilters: ["kind:Pod", "kind:Job", "high"],
        signalsQuery: "api",
        signalsSort: "last_seen_desc",
        signalsRowsPerPage: 25,
      },
    }));
    apiGet.mockResolvedValue(readyDashboardResponse());

    renderDashboard();

    await waitFor(() => expect(screen.getByRole("tab", { name: "Signals" }).getAttribute("aria-selected")).toBe("true"));
    expect(screen.getByText("Signals panel")).toBeTruthy();
    expect(apiGet).toHaveBeenCalledTimes(1);
    const params = new URL(String(apiGet.mock.calls[0][0]), "http://localhost").searchParams;
    const filters = combined ? ["kind:Pod", "kind:Job", "high"] : ["kind:Pod"];
    expect(params.get("signalsFilter")).toBe(filters.join(","));
    expect(params.get("signalsCombined")).toBe(combined ? "true" : null);
    expect(params.get("signalsOffset")).toBe("0");
    expect(JSON.parse(screen.getByTestId("dashboard-signal-state").textContent || "{}")).toMatchObject({
      signalFilter: filters.join(","), signalFilters: filters,
    });
    expect(localStorage.getItem("kview:dashboardTab:v1")).toBe("signals");
    expect(sessionStorage.getItem("kview:savedResourceView:pending")).toBeNull();
  }, 20_000);
});
