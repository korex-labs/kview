// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import DashboardHistoryTab from "./DashboardHistoryTab";
import { historyPolicyChanged } from "./useHistoryRetention";
import { queryFromTrendURL, trendFixture } from "./signalTrends.testFixtures";
import type { SignalTrends } from "./signalTrends";
import { UserSettingsProvider, useUserSettings } from "../../../settingsContext";
import { defaultUserSettings, saveUserSettings } from "../../../settings";

const props = { context: "synthetic-context", token: "synthetic-token", active: true };
const titles = ["Severity", "Signal types", "Nodes", "Namespaces"];
const fetchMock = vi.fn();
const pending: { data: SignalTrends; signal: AbortSignal; resolve: (response: Response) => void; reject: (error: Error) => void }[] = [];
let defer = false;
const json = (data: unknown) => new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json" } });
const card = (title: string) => screen.getByLabelText(`${title} chart header`).parentElement!;
const chart = (title: string) => within(card(title)).getByLabelText(`${title} chart; UTC; unknown intervals are gaps`).querySelector("svg")!;
function select(title: string, value: string) {
  const root = titles.includes(title) ? card(title) : document.body;
  fireEvent.mouseDown(within(root).getByRole("combobox", { name: titles.includes(title) ? `${title} ${value === "Stacked Delta" ? "Type" : "Filter"}` : title }));
  fireEvent.click(screen.getByRole("option", { name: value }));
}
const flush = () => act(async () => {});
async function finish(index: number) { await act(async () => pending[index].resolve(json(pending[index].data))); }
function retain(titles: string[]) {
  const entries = titles.map(title => ({ title, svg: chart(title), html: chart(title).innerHTML, legend: screen.getByLabelText(`${title} legend`) }));
  return () => entries.forEach(({ title, svg, html, legend }) => {
    expect(chart(title)).toBe(svg);
    expect(chart(title).innerHTML).toBe(html);
    expect(screen.getByLabelText(`${title} legend`)).toBe(legend);
    expect(within(card(title)).queryByRole("status", { name: /loading/ })).toBeNull();
  });
}
beforeEach(() => {
  localStorage.clear(); pending.length = 0; defer = false;
  fetchMock.mockReset().mockImplementation((path: string, init: RequestInit) => {
    const context = new Headers(init.headers).get("X-Kview-Context")!;
    if (path === "/api/dataplane/signals/catalog") return json({ active: context, items: [] });
    if (path === "/api/history/settings") return json({ context, policy: { enabled: true, retentionDays: 30 } });
    if (path === "/api/history/inventory") return json({ context, rules: [], nodes: [], namespaces: [], truncated: false });
    const data = trendFixture(queryFromTrendURL(path, context));
    return defer ? new Promise<Response>((resolve, reject) => pending.push({ data, signal: init.signal as AbortSignal, resolve, reject })) : json(data);
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
it.each(titles)("expands only %s and restores the same plot, legend and focus without fetching", async title => {
  render(<DashboardHistoryTab {...props} />); await flush();
  const count = fetchMock.mock.calls.length;
  const stable = retain(titles.filter(other => other !== title));
  const plot = chart(title);
  const legend = screen.getByLabelText(`${title} legend`);
  const open = screen.getByRole("button", { name: `Expand ${title} chart` });
  expect(open.getAttribute("title")).toBe("Expand the chart to fill the window");
  fireEvent.click(open); await flush();
  const dialog = screen.getByRole("dialog", { name: title });
  expect(dialog.contains(plot)).toBe(true);
  expect(dialog.contains(legend)).toBe(true);
  expect(within(dialog).getByRole("button", { name: `Restore ${title} chart` })).toBe(document.activeElement);
  stable();
  expect(fetchMock.mock.calls).toHaveLength(count);
  fireEvent.keyDown(legend, { key: "Escape" }); await flush();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(open);
  expect(chart(title)).toBe(plot);
  expect(screen.getByLabelText(`${title} legend`)).toBe(legend);
  stable();
  expect(fetchMock.mock.calls).toHaveLength(count);
});
it("shares period changes with the expanded chart and keeps the surviving series color", async () => {
  defer = true;
  render(<DashboardHistoryTab {...props} />); await flush();
  const rows = pending[0].data.namespaces;
  rows.unshift({ ...rows[0], key: "earlier", label: "earlier" });
  await finish(0);
  const color = () => getComputedStyle(screen.getByLabelText("Namespaces legend")
    .querySelector('[data-legend-series="synthetic-apps"] [aria-hidden="true"]')!).borderTopColor;
  const original = color();
  expect(original).toBeTruthy();
  const open = screen.getByRole("button", { name: "Expand Namespaces chart" });
  fireEvent.click(open);
  const dialog = within(screen.getByRole("dialog", { name: "Namespaces" }));
  expect(dialog.getByText("earlier")).toBeTruthy();
  fireEvent.mouseDown(dialog.getByRole("combobox", { name: "Period" }));
  fireEvent.click(screen.getByRole("option", { name: "7 days" }));
  expect(pending).toHaveLength(2);
  await finish(1);
  expect(dialog.queryByText("earlier")).toBeNull();
  expect(color()).toBe(original);
  fireEvent.click(dialog.getByRole("button", { name: "Restore Namespaces chart" })); await flush();
  expect(document.activeElement).toBe(open);
  expect(within(screen.getByLabelText("History toolbar")).getByRole("combobox", { name: "Period" }).textContent).toBe("7 days");
  expect(color()).toBe(original);
  expect(pending).toHaveLength(2);
});
it.each(["context", "token"] as const)("shows accepted charts during the return refresh but never across a %s switch", async field => {
  const view = render(<DashboardHistoryTab {...props} />); await flush();
  const populated = () => expect(within(screen.getByLabelText("Namespaces legend")).getByText("synthetic-apps")).toBeTruthy();
  populated();
  defer = true;
  view.rerender(<DashboardHistoryTab {...props} active={false} />);
  expect(screen.queryByLabelText("History diagnostics")).toBeNull();
  view.rerender(<DashboardHistoryTab {...props} />);
  await flush(); // Policy is confirmed; the trend refresh is still pending.
  populated();
  expect(pending).toHaveLength(1);
  view.rerender(<DashboardHistoryTab {...props} {...{ [field]: "synthetic-new" }} />);
  expect(screen.queryByLabelText("History diagnostics")).toBeNull();
  expect(pending[0].signal.aborted).toBe(true);
  await flush(); expect(pending).toHaveLength(2);
  await finish(0);
  expect(screen.queryByText("synthetic-apps")).toBeNull();
  expect(screen.queryByLabelText("History diagnostics")).toBeNull();
  await finish(1); populated();
});
it("waits for the return policy check and never displays charts after recording was disabled elsewhere", async () => {
  const view = render(<DashboardHistoryTab {...props} />); await flush();
  expect(screen.getByLabelText("History diagnostics")).toBeTruthy();
  view.rerender(<DashboardHistoryTab {...props} active={false} />);
  let reply!: (value: Response) => void;
  fetchMock.mockImplementationOnce(() => new Promise<Response>(resolve => { reply = resolve; }));
  const before = fetchMock.mock.calls.length;
  view.rerender(<DashboardHistoryTab {...props} />);
  expect(screen.queryByLabelText("History diagnostics")).toBeNull();
  expect(fetchMock.mock.calls.slice(before).map(([path]) => path)).toEqual(["/api/history/settings"]);
  await act(async () => reply(json({ context: props.context, policy: { enabled: false, retentionDays: 30 } })));
  expect(screen.getByText(/Signal history is off/)).toBeTruthy();
  expect(fetchMock.mock.calls).toHaveLength(before + 1);
});
it("does not restore a previous selection or retain charts through hidden policy invalidation", async () => {
  const view = render(<DashboardHistoryTab {...props} />); await flush();
  defer = true; select("Nodes", "Custom");
  view.rerender(<DashboardHistoryTab {...props} active={false} />);
  expect(pending[0].signal.aborted).toBe(true);
  view.rerender(<DashboardHistoryTab {...props} />);
  await flush(); expect(screen.queryByLabelText("History diagnostics")).toBeNull();
  await finish(1);
  expect(screen.getByLabelText("History diagnostics")).toBeTruthy();
  view.rerender(<DashboardHistoryTab {...props} active={false} />);
  const calls = fetchMock.mock.calls.length;
  act(() => window.dispatchEvent(new Event(historyPolicyChanged)));
  expect(fetchMock.mock.calls).toHaveLength(calls);
  view.rerender(<DashboardHistoryTab {...props} />);
  expect(screen.getByText("Checking history settings…")).toBeTruthy();
  await flush(); expect(screen.queryByLabelText("History diagnostics")).toBeNull();
});
it("keeps initial History progress beside the controls until the trends arrive", async () => {
  defer = true;
  render(<DashboardHistoryTab {...props} />);
  const toolbar = within(screen.getByLabelText("History toolbar"));
  const status = { name: "History loading status" };
  expect(toolbar.getByRole("status", status).textContent).toBe("Checking history settings…");
  await flush();
  expect(toolbar.getByRole("status", status).textContent).toBe("Loading signal trends…");
  expect(toolbar.getByRole("combobox", { name: "Period" })).toBeTruthy();
  expect(pending).toHaveLength(1);
  await finish(0);
  expect(toolbar.queryByRole("status", status)).toBeNull();
});
it.each(["Signal types", "Nodes", "Namespaces"])("keeps other SVG instances, values and legends unchanged while %s ranking loads and commits", async title => {
  render(<DashboardHistoryTab {...props} />); await flush();
  const stable = retain(titles.filter(other => other !== title));
  const previous = chart(title);
  defer = true; select(title, "Stacked Delta");
  stable(); expect(chart(title)).toBe(previous);
  expect(within(card(title)).getByRole("status", { name: /loading/ }).textContent).toContain("Loading");
  expect(screen.queryByText("Loading signal trends…")).toBeNull();
  await finish(0); stable();
  expect(chart(title).querySelectorAll(".MuiBarChart-element")).toHaveLength(1);
  expect(chart(title).querySelectorAll(".MuiLineChart-line")).toHaveLength(0);
  expect(screen.queryByRole("status", { name: /loading/ })).toBeNull();
  expect(fetchMock.mock.calls.filter(([path]) => path === "/api/dataplane/signals/catalog")).toHaveLength(1);
  expect(fetchMock.mock.calls.filter(([path]) => path === "/api/history/inventory")).toHaveLength(1);
  // Use the chart's focus target, not the ranking select's tab stop.
  const target = chart(title).parentElement!.querySelector('[tabindex="0"]')!;
  fireEvent.focus(target); fireEvent.keyDown(target, { key: "ArrowRight" });
  expect(within(screen.getByRole("tooltip")).getByText("+4")).toBeTruthy();
});
it("scopes Nodes Custom edits and ignores an obsolete success even when transport ignores abort", async () => {
  render(<DashboardHistoryTab {...props} />); await flush();
  const stable = retain(["Severity", "Signal types", "Namespaces"]);
  defer = true; select("Nodes", "Custom"); stable();
  const field = within(card("Nodes")).getByRole("combobox", { name: "Select nodes" });
  fireEvent.change(field, { target: { value: "synthetic" } });
  fireEvent.click(screen.getByRole("option", { name: /synthetic-worker · retained/ }));
  fireEvent.keyDown(field, { key: "Escape" });
  expect(pending).toHaveLength(2); expect(pending[0].signal.aborted).toBe(true);
  stable(); await finish(1); stable();
  expect(chart("Nodes").querySelectorAll(".MuiLineChart-line")).toHaveLength(1);
  const settled = chart("Nodes").innerHTML;
  await finish(0); stable(); expect(chart("Nodes").innerHTML).toBe(settled);
  expect(within(card("Nodes")).queryByRole("status", { name: /loading/ })).toBeNull();
});
it("keeps a filter failure local, preserves charts and retries only the pending selection", async () => {
  render(<DashboardHistoryTab {...props} />); await flush();
  const stable = retain(["Severity", "Nodes", "Namespaces"]);
  defer = true; select("Signal types", "Stacked Delta");
  await act(async () => pending[0].reject(new Error("synthetic-filter-failure")));
  stable(); expect(within(card("Signal types")).getByRole("alert").textContent).toContain("synthetic-filter-failure");
  expect(chart("Signal types").querySelectorAll(".MuiLineChart-line")).toHaveLength(1);
  fireEvent.click(within(card("Signal types")).getByRole("button", { name: "Retry signals" }));
  await finish(1); stable();
  expect(chart("Signal types").querySelectorAll(".MuiBarChart-element")).toHaveLength(1);
});
it("treats disabled shared history as a global error even during a local selection request", async () => {
  render(<DashboardHistoryTab {...props} />); await flush();
  defer = true; select("Nodes", "Stacked Delta");
  await act(async () => pending[0].resolve(new Response(JSON.stringify({ error: "off" }), { status: 409 })));
  expect(screen.getByRole("alert").textContent).toContain("Signal history is off");
  expect(within(card("Nodes")).queryByRole("alert")).toBeNull();
  expect(screen.queryByLabelText("History diagnostics")).toBeNull();
  for (const title of titles) {
    expect(card(title).querySelectorAll(".MuiLineChart-line, .MuiBarChart-element")).toHaveLength(0);
    expect(within(card(title)).queryByText(/No retained series/)).toBeNull();
  }
});
it("tracks two pending chart edits against the accepted snapshot and ignores the superseded failure", async () => {
  render(<DashboardHistoryTab {...props} />); await flush();
  const stable = retain(["Severity", "Namespaces"]);
  defer = true; select("Signal types", "Stacked Delta"); select("Nodes", "Stacked Delta");
  expect(pending[0].signal.aborted).toBe(true);
  for (const title of ["Signal types", "Nodes"]) expect(within(card(title)).getByRole("status", { name: /loading/ })).toBeTruthy();
  stable(); await act(async () => pending[0].reject(new Error("obsolete failure")));
  expect(screen.queryByText(/obsolete failure/)).toBeNull();
  expect(screen.getAllByRole("status", { name: /loading/ })).toHaveLength(2);
  await finish(1); stable();
  for (const title of ["Signal types", "Nodes"]) expect(chart(title).querySelectorAll(".MuiBarChart-element")).toHaveLength(1);
});
it("keeps unrelated charts stable through Namespace Tag selection changes", async () => {
  const settings = defaultUserSettings(); settings.resourceTags.enabled = true;
  settings.resourceTags.definitions = [{ id: "synthetic-tag", name: "Synthetic team", color: "#123456" }];
  settings.resourceTags.assignments = { "synthetic-context/namespaces//synthetic-apps": ["synthetic-tag"] };
  saveUserSettings(settings);
  render(<UserSettingsProvider><DashboardHistoryTab {...props} namespaceInventory={{ context: props.context, token: props.token, items: [{ name: "synthetic-apps" }] }} /></UserSettingsProvider>); await flush();
  const stable = retain(["Severity", "Signal types", "Nodes"]);
  defer = true; select("Namespaces", "Tag"); stable(); await finish(0); stable();
  fireEvent.mouseDown(screen.getByRole("combobox", { name: "Namespace tags" })); fireEvent.click(screen.getByRole("option", { name: "Synthetic team" })); fireEvent.keyDown(screen.getByRole("combobox", { name: "Namespace tags" }), { key: "Escape" }); stable(); await finish(1); stable();
  expect(pending[1].data.namespaces[0].key).toBe("synthetic-apps");
  expect(chart("Namespaces").querySelectorAll(".MuiLineChart-line")).toHaveLength(1);
});
function ToggleTags() {
  const { setSettings } = useUserSettings();
  return <button onClick={() => setSettings(old => ({ ...old, resourceTags: { ...old.resourceTags, enabled: !old.resourceTags.enabled } }))}>Toggle tags</button>;
}
it("keeps other SVGs stable when a saved Tag ranking is disabled and restored", async () => {
  const settings = defaultUserSettings(); settings.resourceTags.enabled = true;
  settings.resourceTags.definitions = [{ id: "synthetic-tag", name: "Synthetic team", color: "#123456" }];
  saveUserSettings(settings);
  render(<UserSettingsProvider><ToggleTags /><DashboardHistoryTab {...props} /></UserSettingsProvider>); await flush();
  select("Namespaces", "Tag"); await flush();
  const stable = retain(["Severity", "Signal types", "Nodes"]);
  defer = true;
  fireEvent.click(screen.getByText("Toggle tags")); stable();
  expect(within(card("Namespaces")).getByRole("status", { name: /loading/ })).toBeTruthy();
  await finish(0); stable();
  fireEvent.click(screen.getByText("Toggle tags")); stable();
  await finish(1); stable();
  expect(fetchMock.mock.calls.filter(([path]) => path === "/api/history/inventory")).toHaveLength(1);
  expect(fetchMock.mock.calls.filter(([path]) => path === "/api/dataplane/signals/catalog")).toHaveLength(1);
});
it("publishes genuinely changed shared values without replacing other chart SVGs", async () => {
  render(<DashboardHistoryTab {...props} />); await flush();
  const severity = chart("Severity"), before = severity.innerHTML;
  const stable = retain(["Nodes", "Namespaces"]);
  defer = true; select("Signal types", "Stacked Delta");
  const series = pending[0].data.severity[0]; series.points[0].counts!.high = 9; series.totalScore = 13;
  await finish(0); stable();
  expect(chart("Severity")).toBe(severity); expect(severity.innerHTML).not.toBe(before);
  expect(within(card("Severity")).queryByRole("status", { name: /loading/ })).toBeNull();
});
it.each(["context", "token"] as const)("reloads all for period changes, aggregates detail locally and clears old %s data", async field => {
  const view = render(<DashboardHistoryTab {...props} />); await flush();
  const count = fetchMock.mock.calls.length;
  select("Detail", "3 hours"); await flush(); expect(fetchMock.mock.calls).toHaveLength(count);
  defer = true; select("Period", "7 days");
  expect(screen.getByText("Loading signal trends…")).toBeTruthy();
  expect(screen.queryByLabelText("History diagnostics")).toBeNull();
  const toolbar = screen.getByLabelText("History toolbar");
  expect(toolbar.contains(screen.getByRole("status", { name: "History loading status" }))).toBe(true);
  expect(within(toolbar).getByRole("combobox", { name: "Period" })).toBeTruthy();
  expect(within(toolbar).getByRole("combobox", { name: "Detail" })).toBeTruthy();
  await finish(0);
  expect(screen.queryByRole("status", { name: "History loading status" })).toBeNull();
  select("Period", "30 days");
  expect(screen.getByText("Loading signal trends…")).toBeTruthy();
  await finish(1);
  select("Nodes", "Custom");
  view.rerender(<DashboardHistoryTab {...props} {...{ [field]: "synthetic-other" }} />);
  expect(pending[2].signal.aborted).toBe(true);
  expect(screen.queryByLabelText("History diagnostics")).toBeNull();
  for (const title of titles) expect(screen.queryByLabelText(`${title} chart header`)).toBeNull();
  await flush(); // The new identity must confirm recording before mounting its empty charts.
  for (const title of titles) {
    expect(card(title).querySelectorAll(".MuiLineChart-line, .MuiBarChart-element")).toHaveLength(0);
    expect(within(card(title)).queryByText(/No retained series/)).toBeNull();
  }
  await finish(2); expect(screen.queryByLabelText("History diagnostics")).toBeNull();
  await finish(3); expect(screen.getByLabelText("History diagnostics")).toBeTruthy();
});
