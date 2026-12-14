// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { notifyApiFailure, notifyApiSuccess } from "../../../connectionState";
import DashboardView from "./DashboardView";
import { ActiveContextProvider } from "../../../activeContext";
import { defaultUserSettings, saveUserSettings } from "../../../settings";
import { UserSettingsProvider } from "../../../settingsContext";
import { dashboardResponse, coldContextSwitchDashboardResponse, readyDashboardResponse } from "./dashboardResponse.testFixtures";

const get = vi.hoisted(() => vi.fn());
vi.mock("../../../api", () => {
  const request = (path: string, ...args: unknown[]) => path === "/api/dataplane/metrics/status"
    ? Promise.resolve({}) : get(path, ...args);
  return { apiGet: request, apiPost: request, apiGetWithContext: request };
});
function dashboard(context = "synthetic-a", token = "test") {
  return <ActiveContextProvider value={context}><UserSettingsProvider><DashboardView token={token} /></UserSettingsProvider></ActiveContextProvider>;
}
function deferred() {
  let resolve!: (response: ReturnType<typeof dashboardResponse>) => void;
  const promise = new Promise<ReturnType<typeof dashboardResponse>>(r => { resolve = r; });
  return { promise, resolve };
}
function partial() {
  const res = readyDashboardResponse();
  const item = res.item!;
  Object.assign(item.coverage, { persistenceHydrating: true, visibleNamespaces: 3, resourceTotalsCompleteness: "partial" });
  item.resources.pods = 37;
  item.dataplane.startedAt = "2026-01-01T00:00:00Z";
  return res;
}
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const statusName = { name: "Dataplane loading status" };
const status = () => screen.getByRole("status", statusName);
const resource = (label: string) => screen.getByText(label).nextElementSibling?.textContent;
const nodeTotal = () => screen.getByText("Nodes total").nextElementSibling?.textContent;
beforeEach(() => {
  vi.useFakeTimers();
  localStorage.setItem("kview:dashboardTab:v1", "dataplane");
});
afterEach(() => {
  cleanup(); vi.useRealTimers(); localStorage.clear(); sessionStorage.clear(); get.mockReset(); notifyApiSuccess();
  Reflect.deleteProperty(document, "visibilityState");
});

it("shows the Dataplane sections before HTTP, then scoped subtotals before a retry completes", async () => {
  const first = deferred(), second = deferred();
  get.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise).mockRejectedValueOnce(new Error("offline"));
  render(dashboard());
  expect(screen.getByLabelText("Dataplane toolbar").contains(status())).toBe(true);
  const preview = within(screen.getByRole("region", { name: "Dataplane preview" }));
  for (const label of ["Known namespace scope", "Nodes", "Known Resources", "Scope And Freshness", "Coverage", "Dataplane Stats"]) {
    expect(preview.getByText(label)).toBeTruthy();
  }
  expect(preview.getByRole("heading", { name: "Known Resources", level: 6 })).toBeTruthy();
  expect(preview.queryByText("0")).toBeNull();
  expect(status().textContent).toBe("Requesting dataplane statistics…");
  expect(status().querySelector('[role="progressbar"]')).toBeTruthy();
  await act(async () => first.resolve(partial()));
  expect(get.mock.calls.map(c => c[0])).toEqual(["/api/dashboard/dataplane"]);
  expect(resource("Pods")).toBe("37");
  expect(resource("Services")).toBe("0");
  expect(nodeTotal()).toBe("—");
  expect(screen.getByText(/0\/0 req/)).toBeTruthy();
  expect(status().textContent).toMatch(/1 of 3/);
  await tick(1500);
  expect(get).toHaveBeenCalledTimes(2);
  expect(resource("Pods")).toBe("37");
  await act(async () => second.resolve(dashboardResponse()));
  expect(status().textContent).toMatch(/0 of 1/);
  expect(resource("Pods")).toBe("37");
  await tick(1500);
  expect(status().textContent).toMatch(/retrying automatically/i);
  expect(resource("Pods")).toBe("37");
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  const ready = readyDashboardResponse();
  ready.item!.resources.pods = 0;
  ready.item!.visibility.nodesObservedAt = "2026-01-01T00:00:00Z";
  get.mockResolvedValueOnce(ready);
  await tick(1500);
  expect(resource("Pods")).toBe("0");
  expect(nodeTotal()).toBe("0");
  expect(screen.queryByRole("status", statusName)).toBeNull();
});

it("backs off after twelve fast retries without competing with the normal poll", async () => {
  const settings = defaultUserSettings();
  settings.dataplane.global.dashboard.refreshSec = 30;
  saveUserSettings(settings);
  get.mockResolvedValue(coldContextSwitchDashboardResponse());
  render(dashboard());
  await tick(0);
  expect(resource("Pods")).toBe("—");
  expect(status().textContent).not.toMatch(/0 of 0|hydrating/i);
  await tick(18000);
  expect(get).toHaveBeenCalledTimes(13);
  await tick(29999);
  expect(get).toHaveBeenCalledTimes(13);
  get.mockResolvedValueOnce(readyDashboardResponse());
  await tick(1);
  expect(get).toHaveBeenCalledTimes(14);
  expect(screen.queryByRole("status", statusName)).toBeNull();
});

it.each([["synthetic-b", "test"], ["synthetic-a", "other-token"]])("isolates late retries across %s / %s", async (context, token) => {
  const old = deferred(), current = deferred();
  get.mockResolvedValueOnce(partial()).mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
  get.mockResolvedValue(readyDashboardResponse());
  const view = render(dashboard());
  await tick(1500);
  expect(resource("Pods")).toBe("37");
  view.rerender(dashboard(context, token));
  await act(async () => old.resolve(partial()));
  expect(screen.queryByText("37")).toBeNull();
  expect(status().textContent).toMatch(/requesting/i);
  await act(async () => current.resolve(dashboardResponse()));
  expect(resource("Pods")).toBe("—");
  fireEvent.click(screen.getByRole("tab", { name: "Signals" }));
  await tick(30000);
  expect(get.mock.calls.filter(c => c[0] === "/api/dashboard/dataplane")).toHaveLength(3);
});

it("pauses automatic recovery while hidden or disconnected", async () => {
  get.mockResolvedValue(coldContextSwitchDashboardResponse());
  render(dashboard());
  await tick(0);
  const visible = (value: string) => act(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  visible("hidden");
  await tick(30000);
  expect(get).toHaveBeenCalledTimes(1);
  act(() => notifyApiFailure("backend", "offline"));
  visible("visible");
  await tick(30000);
  expect(get).toHaveBeenCalledTimes(1);
  expect(status().textContent).toMatch(/connection/i);
  get.mockResolvedValueOnce(readyDashboardResponse());
  act(() => notifyApiSuccess());
  await tick(0);
  expect(get).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("status", statusName)).toBeNull();
});
