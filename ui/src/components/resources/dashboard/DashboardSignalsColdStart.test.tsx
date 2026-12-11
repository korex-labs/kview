// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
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
function dashboard(context = "synthetic-a") {
  return <ActiveContextProvider value={context}><UserSettingsProvider><DashboardView token="test" /></UserSettingsProvider></ActiveContextProvider>;
}
function deferred() {
  let resolve!: (response: ReturnType<typeof dashboardResponse>) => void;
  const promise = new Promise<ReturnType<typeof dashboardResponse>>(r => { resolve = r; });
  return { promise, resolve };
}
function partial() {
  const res = dashboardResponse();
  res.item!.coverage.persistenceHydrating = true;
  Object.assign(res.item!.signals!, { total: 1, itemsTotal: 1, items: [{ kind: "Pod", name: "synthetic-pod", severity: "high", score: 9, reason: "Synthetic restart" }] });
  return res;
}
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const status = () => screen.getByRole("status", { name: "Signals loading status" });
const empty = "No cached-scope signals for this filter.";
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); localStorage.clear(); sessionStorage.clear(); get.mockReset(); });

it("shows triage headers before HTTP resolves and publishes partial rows before any retry", async () => {
  const first = deferred(), second = deferred();
  get.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise).mockResolvedValueOnce(readyDashboardResponse());
  render(dashboard());
  expect(status().textContent).toMatch(/requesting/i);
  const toolbar = screen.getByLabelText("Signals toolbar");
  expect(toolbar.contains(status())).toBe(true);
  expect(toolbar.contains(screen.getByRole("combobox", { name: "Saved view" }))).toBe(true);
  expect(status().textContent).not.toMatch(/hydrating|coverage/i);
  expect(screen.getAllByRole("columnheader").map(h => h.textContent)).toEqual(["Status", "Kind", "Resource", "Details", "First seen", "Last verified"]);
  expect(screen.queryByText("0")).toBeNull();
  expect(screen.queryByText(empty)).toBeNull();
  await act(async () => first.resolve(partial()));
  const row = screen.getByText("Synthetic restart");
  expect(status().textContent).toMatch(/loading signals/i);
  expect(get).toHaveBeenCalledTimes(1);
  await tick(1499);
  expect(get).toHaveBeenCalledTimes(1);
  await tick(1);
  expect(get).toHaveBeenCalledTimes(2);
  expect(screen.getByText("Synthetic restart")).toBe(row);
  await act(async () => second.resolve(dashboardResponse()));
  expect(screen.getByText("Synthetic restart")).toBe(row);
  expect(status().textContent).toMatch(/0 of 1/);
  await tick(1500);
  expect(screen.getByText(empty)).toBeTruthy();
  expect(screen.queryByText("Synthetic restart")).toBeNull();
  expect(screen.queryByRole("status", { name: "Signals loading status" })).toBeNull();
});

it("backs off after twelve warmup retries and finishes automatically", async () => {
  get.mockResolvedValue(coldContextSwitchDashboardResponse());
  render(dashboard());
  await tick(0);
  const header = screen.getByRole("columnheader", { name: "Resource" });
  await tick(18000);
  expect(get).toHaveBeenCalledTimes(13);
  expect(status().textContent).toMatch(/loading signals/i);
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  expect(screen.getByRole("columnheader", { name: "Resource" })).toBe(header);
  expect(screen.queryByText(empty)).toBeNull();
  await tick(29999);
  expect(get).toHaveBeenCalledTimes(13);
  get.mockResolvedValueOnce(readyDashboardResponse());
  await tick(1);
  expect(get).toHaveBeenCalledTimes(14);
  expect(screen.queryByRole("status", { name: "Signals loading status" })).toBeNull();
  expect(screen.getByText(empty)).toBeTruthy();
});

it("keeps usable rows through a background refresh, its failure, and automatic recovery", async () => {
  const settings = defaultUserSettings();
  settings.dataplane.global.dashboard.refreshSec = 30;
  saveUserSettings(settings);
  const ready = partial();
  ready.item!.coverage = readyDashboardResponse().item!.coverage;
  ready.item!.visibility = readyDashboardResponse().item!.visibility;
  const refresh = deferred();
  get.mockResolvedValueOnce(ready).mockReturnValueOnce(refresh.promise).mockRejectedValueOnce(new Error("offline"));
  render(dashboard());
  await tick(0);
  const row = screen.getByText("Synthetic restart");
  await tick(29999);
  expect(get).toHaveBeenCalledTimes(1);
  await tick(1);
  expect(get).toHaveBeenCalledTimes(2);
  expect(screen.getByText("Synthetic restart")).toBe(row);
  await act(async () => refresh.resolve(dashboardResponse()));
  await tick(1500);
  expect(status().textContent).toMatch(/retrying automatically/i);
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  expect(screen.getByText("Synthetic restart")).toBe(row);
  get.mockResolvedValueOnce(readyDashboardResponse());
  await tick(1500);
  expect(screen.getByText(empty)).toBeTruthy();
  expect(get).toHaveBeenCalledTimes(4);
});

it("does not publish another context's partial rows, warmup reason or late retry", async () => {
  const old = deferred(), current = deferred();
  get.mockResolvedValueOnce(partial()).mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
  const view = render(dashboard());
  await tick(0);
  expect(screen.getByText("Synthetic restart")).toBeTruthy();
  await tick(1500);
  view.rerender(dashboard("synthetic-b"));
  await act(async () => old.resolve(partial()));
  expect(screen.queryByText("Synthetic restart")).toBeNull();
  expect(status().textContent).toMatch(/requesting/i);
  await act(async () => current.resolve(readyDashboardResponse()));
  expect(screen.getByText(empty)).toBeTruthy();
  await tick(1500);
  expect(get).toHaveBeenCalledTimes(3);
});
