// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { historyPolicyChanged } from "./useHistoryRetention";
import DashboardHistoryTab from "./DashboardHistoryTab";
import { UserSettingsProvider, useUserSettings } from "../../../settingsContext";
import { defaultUserSettings, loadUserSettings, saveUserSettings, USER_SETTINGS_KEY } from "../../../settings";
import { normalizeHistoryPreferences } from "../../../historyPreferences";
import { queryFromTrendURL, trendFixture } from "./signalTrends.testFixtures";

// This suite owns preferences/lifecycle; real charts have separate coverage.
vi.mock("./SignalTrendsChart", () => ({ default: () => <div /> }));
const props = { token: "synthetic-token", context: "synthetic-a", active: true };
const node = '["synthetic-worker","synthetic-uid"]';
const fetchMock = vi.fn();
const calls = () => fetchMock.mock.calls.filter(([path]) => path.startsWith("/api/history/signal-trends?"));
const query = () => { const requests = calls(); const [path, init] = requests[requests.length - 1]; return queryFromTrendURL(path, new Headers(init.headers).get("X-Kview-Context")!); };
const loaded = () => screen.findByLabelText("History diagnostics");
function select(name: string, option: string) {
  fireEvent.mouseDown(screen.getByRole("combobox", { name }));
  fireEvent.click(screen.getByRole("option", { name: option }));
}
function UnrelatedSetting() {
  const { setSettings } = useUserSettings();
  return <button onClick={() => setSettings(old => ({ ...old, logs: { ...old.logs, wrap: !old.logs.wrap } }))}>Unrelated setting</button>;
}
function Shell({ context = props.context, active = true, token = props.token }: { context?: string; active?: boolean; token?: string }) {
  return <UserSettingsProvider><UnrelatedSetting /><DashboardHistoryTab {...props} context={context} token={token} active={active} /></UserSettingsProvider>;
}
beforeEach(() => {
  localStorage.clear(); fetchMock.mockReset();
  fetchMock.mockImplementation((path: string, init: RequestInit) => {
    const context = new Headers(init.headers).get("X-Kview-Context")!;
    if (path === "/api/history/settings") return Promise.resolve(Response.json({ context, policy: { enabled: true, retentionDays: 30 } }));
    const data = path === "/api/history/inventory" ? { context, rules: [], nodes: [], namespaces: [], truncated: false } : trendFixture(queryFromTrendURL(path, context));
    if ("severity" in data) data.nodes = data.nodes.map(series => series.key.includes("old-uid") ? {
      ...series, label: series.key, totalScore: 0, changesScore: 0,
      points: series.points.map(point => ({ ...point, directionalDelta: undefined, counts: null, sampleAt: "0001-01-01T00:00:00Z", sourceAt: "0001-01-01T00:00:00Z", reason: "no-sample" })),
    } : series);
    return Promise.resolve(new Response(JSON.stringify(data), { status: 200, headers: { "Content-Type": "application/json" } }));
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
it("reads quarters for 24-hour fine detail, reuses them for pairs, and switches back to hourly on longer periods", async () => {
  render(<Shell />); await loaded();
  select("Detail", "15 minutes"); await loaded();
  expect(query().resolutionMinutes).toBe(15);
  expect(calls()).toHaveLength(2);
  select("Detail", "30 minutes");
  expect(calls()).toHaveLength(2);
  cleanup(); render(<Shell />); await loaded();
  expect(screen.getByRole("combobox", { name: "Detail" }).textContent).toBe("30 minutes");
  expect(query().resolutionMinutes).toBe(15);
  select("Period", "7 days"); await loaded();
  expect(query().resolutionMinutes).toBeUndefined();
  expect(screen.getByRole("combobox", { name: "Detail" }).textContent).toBe("3 hours");
});
it("normalizes invalid stored controls, defaults fresh/remounted Nodes to Top signals, and remembers manually empty Custom", async () => {
  localStorage.setItem(USER_SETTINGS_KEY, JSON.stringify({ ...defaultUserSettings(), history: { days: 999, hours: false, contexts: { [props.context]: { nodesMode: "recent", rulesMode: "invalid", namespaceMode: "invalid" } } } }));
  const view = render(<Shell />); await loaded();
  expect(query()).toMatchObject({ nodesMode: "topSignals10", rulesMode: "topSignals10", namespacesMode: "topSignals10" });
  expect(screen.getByRole("combobox", { name: "Period" }).textContent).toBe("24 hours");
  expect(screen.getByRole("combobox", { name: "Detail" }).textContent).toBe("Hourly");
  view.rerender(<Shell active={false} />); view.rerender(<Shell />); await loaded();
  expect(query().nodesMode).toBe("topSignals10");
  select("Nodes Filter", "Custom"); await loaded();
  cleanup(); render(<Shell />); await loaded();
  expect(query()).toMatchObject({ nodesMode: "custom", nodes: [] });
  expect(loadUserSettings().history.contexts[props.context].nodes).toEqual([]);
  expect(calls()).toHaveLength(4);
});
it("persists manual period/detail/ranking and Node UID through section back and fresh provider reload without write/fetch loops", async () => {
  const view = render(<Shell />); await loaded();
  expect(query().nodesMode).toBe("topSignals10"); expect(calls()).toHaveLength(1);
  select("Period", "7 days"); await loaded();
  expect(screen.getByRole("combobox", { name: "Detail" }).textContent).toBe("3 hours");
  select("Detail", "Daily"); expect(calls()).toHaveLength(2);
  select("Signal types Type", "Stacked Delta"); await loaded();
  select("Nodes Filter", "Custom"); await loaded();
  const field = screen.getByRole("combobox", { name: "Select nodes" });
  fireEvent.mouseDown(field);
  fireEvent.click(await screen.findByRole("option", { name: /synthetic-worker · retained/ })); await loaded();
  fireEvent.keyDown(field, { key: "Escape" });
  expect(query().nodes).toEqual([node]); expect(calls()).toHaveLength(5);
  select("Severity Type", "Line Histogram");
  select("Nodes Type", "Stacked Delta");
  expect(calls()).toHaveLength(5);
  const saved = loadUserSettings().history;
  fireEvent.change(field, { target: { value: "ephemeral-search" } });
  fireEvent.keyDown(field, { key: "Escape" });
  fireEvent.click(screen.getByText("Unrelated setting"));
  await act(async () => {});
  expect(calls()).toHaveLength(5); expect(loadUserSettings().history).toEqual(saved);
  view.rerender(<Shell active={false} />);
  expect(screen.queryByRole("combobox", { name: "Period" })).toBeNull();
  view.rerender(<Shell />); await loaded();
  expect(calls()).toHaveLength(6); expect(query().nodes).toEqual([node]);
  expect((screen.getByRole("combobox", { name: "Select nodes" }) as HTMLInputElement).value).toBe("");
  cleanup(); render(<Shell />); await loaded();
  expect(calls()).toHaveLength(7); expect(query().nodes).toEqual([node]);
  expect(query().rulesMode).toBe("topChanges10");
  expect(screen.getByRole("combobox", { name: "Severity Type" }).textContent).toBe("Line Histogram");
  expect(screen.getByRole("combobox", { name: "Nodes Type" }).textContent).toBe("Stacked Delta");
  expect(screen.getByRole("combobox", { name: "Nodes Filter" }).textContent).toBe("Custom");
  expect(screen.getByRole("combobox", { name: "Period" }).textContent).toBe("7 days");
  expect(screen.getByRole("combobox", { name: "Detail" }).textContent).toBe("Daily");
  expect(loadUserSettings().history).toEqual(saved);
});
it("restores independent context filters, explicit empty Custom, and stale UID without substituting another node", async () => {
  const settings = defaultUserSettings();
  const stale = '["synthetic-worker","old-uid"]';
  settings.history = normalizeHistoryPreferences({ days: 30, hours: 6, contexts: {
    "synthetic-a": { nodesMode: "custom", nodes: [stale], namespaceMode: "custom", namespaces: ["synthetic-apps"], rulesMode: "custom", rules: [] },
    "synthetic-b": { nodesMode: "topChanges10", namespaceMode: "custom", namespaces: [] },
  } });
  saveUserSettings(settings);
  const view = render(<Shell />); await loaded();
  expect(query()).toMatchObject({ nodes: [stale], namespaces: ["synthetic-apps"], rulesMode: "custom", rules: [] });
  const field = within(screen.getByLabelText("Nodes chart header")).getByRole("combobox", { name: "Select nodes" });
  fireEvent.mouseDown(field);
  const retained = await screen.findByRole("checkbox", { name: `${stale} · retained` });
  expect((retained as HTMLInputElement).checked).toBe(true);
  fireEvent.keyDown(field, { key: "Escape" });
  expect(loadUserSettings().history.contexts[props.context].nodes).toEqual([stale]);
  view.rerender(<Shell context="synthetic-b" />); await loaded();
  expect(query()).toMatchObject({ nodesMode: "topChanges10", nodes: [], namespacesMode: "custom", namespaces: [] });
  expect(screen.getByRole("combobox", { name: "Period" }).textContent).toBe("30 days");
  view.rerender(<Shell context="synthetic-new" />); await loaded();
  expect(query()).toMatchObject({ nodesMode: "topSignals10", nodes: [], namespacesMode: "topSignals10", namespaces: [] });
  view.rerender(<Shell token="synthetic-renewed" />); await loaded();
  expect(query().nodes).toEqual([stale]);
  expect(loadUserSettings().history).toEqual(settings.history); expect(calls()).toHaveLength(4);
});
it("persists a manually selected namespace tag through provider reload and falls back without losing unavailable tags", async () => {
  const settings = defaultUserSettings(); settings.resourceTags.enabled = true;
  settings.resourceTags.definitions = [{ id: "synthetic-tag", name: "Synthetic team", color: "#123456" }];
  saveUserSettings(settings);
  render(<Shell />); await loaded();
  select("Namespaces Filter", "Tag"); await loaded(); fireEvent.mouseDown(screen.getByRole("combobox", { name: "Namespace tags" })); fireEvent.click(screen.getByRole("option", { name: "Synthetic team" })); fireEvent.keyDown(screen.getByRole("combobox", { name: "Namespace tags" }), { key: "Escape" });
  const saved = loadUserSettings();
  expect(saved.history.contexts[props.context]).toMatchObject({ namespaceMode: "tag", namespaceTags: ["synthetic-tag"] });
  cleanup(); render(<Shell />); await loaded();
  expect(screen.getByText("Synthetic team")).toBeTruthy();
  cleanup(); saved.resourceTags.definitions = []; saveUserSettings(saved);
  render(<Shell />); await loaded();
  expect(screen.queryByRole("combobox", { name: "Namespace tags" })).toBeNull();
  expect(query().namespacesMode).toBe("topSignals10");
  expect(loadUserSettings().history).toEqual(saved.history);
  expect(query().namespaces).toEqual([]);
});
// Delay policy independently of trends: observe every outgoing bound, not just
// the final selected label or the last URL after the policy settles.
function retentionFixture() {
  const settings = defaultUserSettings();
  settings.history = normalizeHistoryPreferences({ days: 90, hours: 240 });
  saveUserSettings(settings);
  const reads: { context: string; signal?: AbortSignal | null; reply: (data: unknown) => void; fail: () => void }[] = [];
  fetchMock.mockImplementation((path: string, init: RequestInit) => {
    const context = new Headers(init.headers).get("X-Kview-Context")!;
    if (path === "/api/history/settings") return new Promise<Response>((resolve, reject) => {
      reads.push({ context, signal: init.signal, reply: data => resolve(Response.json(data)), fail: () => reject(new Error("offline")) });
    });
    if (path.startsWith("/api/history/signal-trends?")) return new Promise<Response>(() => {});
    return Promise.resolve(Response.json({ context, active: context, rules: [], nodes: [], namespaces: [], items: [] }));
  });
  const bounds = () => calls().map(([path, init]) => {
    const context = new Headers(init.headers).get("X-Kview-Context");
    const q = new URLSearchParams(path.split("?")[1]);
    return [context, (Date.parse(q.get("to")!) - Date.parse(q.get("from")!)) / 86400000];
  });
  return { reads, bounds, saved: settings.history };
}
function expect90Option(available: boolean) {
  fireEvent.mouseDown(screen.getByRole("combobox", { name: "Period" }));
  expect(!!screen.queryByRole("option", { name: "90 days" })).toBe(available);
  fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
}
it("uses exact effective retention across contexts, ignores late policy, and keeps saved 90-day detail", async () => {
  const { reads, bounds, saved } = retentionFixture();
  const a = props.context, b = "synthetic-b";
  const view = render(<Shell />);
  expect90Option(false);
  view.rerender(<Shell context={b} />);
  expect(reads.map(r => r.context)).toEqual([a, b]);
  expect(reads[0].signal?.aborted).toBe(true);
  await act(async () => reads[1].reply({ context: b, global: { retentionDays: 90 }, policy: { enabled: true, retentionDays: 30 } }));
  await act(async () => reads[0].reply({ context: a, policy: { enabled: true, retentionDays: 90 } }));
  expect90Option(false); select("Detail", "12 hours");
  expect(bounds()).toEqual([[b, 30]]);
  view.rerender(<Shell />);
  await act(async () => reads[2].reply({ context: a, global: { retentionDays: 30 }, policy: { enabled: true, retentionDays: 90 } }));
  expect90Option(true);
  expect(screen.getByLabelText("Detail").textContent).toBe("10 days");
  expect(bounds()).toEqual([[b, 30], [a, 90]]);
  expect(loadUserSettings().history).toEqual(saved);
});
it("rechecks autosaves, rejects mismatched policy, and retries failed reads without widening trend bounds", async () => {
  const { reads, bounds, saved } = retentionFixture();
  const context = props.context;
  render(<Shell />);
  const valid = { context, policy: { enabled: true, retentionDays: 90 } };
  await act(async () => reads[0].reply(valid));
  const invalidate = () => act(() => { window.dispatchEvent(new Event(historyPolicyChanged)); });
  invalidate(); invalidate();
  expect90Option(false);
  await act(async () => reads[2].reply({ ...valid, context: "synthetic-other" }));
  await act(async () => reads[1].reply(valid));
  expect90Option(false);
  fireEvent.click(screen.getByRole("button", { name: "Retry retention" }));
  await act(async () => reads[3].fail());
  expect90Option(false);
  expect(bounds()).toEqual([[context, 90]]);
  fireEvent.click(screen.getByRole("button", { name: "Retry retention" }));
  await act(async () => reads[4].reply(valid));
  expect90Option(true);
  expect(bounds().pop()).toEqual([context, 90]);
  expect(loadUserSettings().history).toEqual(saved);
});
