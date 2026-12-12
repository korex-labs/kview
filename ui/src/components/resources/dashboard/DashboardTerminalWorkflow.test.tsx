// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ActiveContextProvider } from "../../../activeContext";
import { UserSettingsProvider } from "../../../settingsContext";
import { apiGet, apiGetWithContext } from "../../../api";
import { LocalTerminalProvider } from "../../activity/localTerminals";
import { resourceDraft } from "../../activity/ResourceTerminalAction";
import ActivityPanel from "../../activity/ActivityPanel";
import DashboardView from "./DashboardView";
import { readyDashboardResponse } from "./dashboardResponse.testFixtures";

vi.mock("../../../api", async original => ({ ...await original<typeof import("../../../api")>(), apiGet: vi.fn(), apiGetWithContext: vi.fn() }));
vi.mock("../../../connectionState", async original => ({ ...await original<typeof import("../../../connectionState")>(),
  useConnectionState: () => ({ health: "healthy", clusterHealth: "healthy", backendHealth: "healthy" }) }));
vi.mock("../../../investigationSnapshots", () => ({ listInvestigationSnapshots: () => Promise.resolve([]) }));
vi.mock("../../mutations/useResourceCapabilities", () => ({ useResourceCapabilities: () => ({}), RBAC_DISABLED_REASON: "Denied" }));
vi.mock("../../mutations/useMutationDialog", () => ({ useMutationDialog: () => ({ open: vi.fn() }) }));
const terminals = vi.hoisted(() => new Map<HTMLElement, { input: (text: string) => void; writes: string[] }>());
vi.mock("../../activity/activityXterm", () => ({ createActivityXterm() {
  const textarea = document.createElement("textarea");
  const writes: string[] = [];
  return { term: { cols: 160, options: {}, textarea, open: (host: HTMLElement) => host.appendChild(textarea),
    write: (text: string) => writes.push(text), focus: () => textarea.focus(), dispose: () => textarea.remove(),
    onData(input: (text: string) => void) { terminals.set(textarea, { input, writes }); return { dispose() {} }; },
    onResize: () => ({ dispose() {} }) }, fitAddon: { fit() {} } };
} }));
afterEach(() => { cleanup(); terminals.clear(); vi.unstubAllGlobals(); vi.clearAllMocks(); localStorage.clear(); sessionStorage.clear(); });

function shell(context: string) {
  return <ActiveContextProvider value={context}><UserSettingsProvider><LocalTerminalProvider>
    <DashboardView token="fixture" /><ActivityPanel token="fixture" initialOpen={false} />
  </LocalTerminalProvider></UserSettingsProvider></ActiveContextProvider>;
}
function fixtures(source?: string, detailsContext?: string) {
  vi.mocked(apiGetWithContext).mockImplementation(async (path, _, context) => {
    if (!path.startsWith("/api/dashboard/signals?")) return { items: [] };
    const response = readyDashboardResponse();
    const signal = { kind: "Pod", namespace: context === "west" ? "green" : "blue", name: "api", reason: "Probe failed", score: 1, severity: "high" };
    Object.assign(response.item!.signals!, { total: 1, itemsTotal: 1, items: [signal], top: [signal] });
    return { ...response, active: source ?? context };
  });
  vi.mocked(apiGet).mockImplementation(async (path, _, opts) => /^\/api\/namespaces\/(blue|green)\/pods\/api$/.test(path) ? {
    active: detailsContext ?? new Headers(opts?.headers).get("X-Kview-Context"),
    item: { summary: { name: "api", namespace: path.split("/")[3], uid: "uid", phase: "Running", ready: "1/1" }, conditions: [], containers: [], lifecycle: {}, resources: {} },
  } : { items: [] });
}
it.each([
  ["Pod", "", "api"], ["Pod", "blue\n", "api"], ["Pod", "blue", "api\r\n"],
  ["Pod", "blue", "--help"], ["Pod", "blue", "api;id"], ["Pod", "blue", "api other"],
  ["Pod", "blue", "../api"], ["Pod", "blue", "a".repeat(254)], ["HelmRelease", "blue", "api"],
])("rejects invalid draft target %j/%j/%j", (kind, namespace, name) => {
  expect(resourceDraft(kind, namespace, name)).toBeNull();
});
const button = { name: "Describe in console" };
it("opens independent drafts from a real Signals row and its Pod Overview, preserving scope through context changes", async () => {
  fixtures();
  const run = vi.fn(async () => new Response('{"type":"exit","code":0}\n'));
  vi.stubGlobal("fetch", run);
  const view = render(shell("east"));
  const launch = await screen.findByRole("button", button);
  await act(async () => fireEvent.click(launch));
  const first = await screen.findByRole("textbox", { name: "Local command" }, { timeout: 5000 });
  await waitFor(() => expect(document.activeElement).toBe(first));
  expect(terminals.get(first)!.writes.join("")).toContain("k describe pod/api");
  act(() => terminals.get(first)!.input("-v2"));
  view.rerender(shell("west"));
  fireEvent.click((await screen.findByRole("button", button)).closest("tr")!);
  const card = within(await screen.findByTestId("drawer-pods"));
  fireEvent.click(await card.findByRole("button", button));
  await waitFor(() => expect(screen.getByRole("tab", { name: /^Local 2.*west/ }).getAttribute("aria-selected")).toBe("true"));
  const second = await screen.findByRole("textbox", { name: "Local command" });
  await waitFor(() => expect(document.activeElement).toBe(second));
  expect(second).not.toBe(first);
  expect(terminals.get(second)!.writes.join("")).toContain("k describe pod/api");
  expect(run).not.toHaveBeenCalled();
  await act(async () => terminals.get(second)!.input("\r"));
  fireEvent.click(screen.getByRole("tab", { name: /^Local 1.*east/ }));
  await act(async () => terminals.get(first)!.input("\r"));
  expect(vi.mocked(fetch).mock.calls.map(([url, opts]) => [url, new Headers(opts?.headers).get("X-Kview-Context"), JSON.parse(String(opts?.body))])).toEqual([
    ["/api/console/run", "west", { line: "k describe pod/api", namespace: "green" }],
    ["/api/console/run", "east", { line: "k describe pod/api-v2", namespace: "blue" }],
  ]);
}, 45000);

it.each(["", "other"])("does not offer or inspect a Pod from unverified Signals context %j", async source => {
  fixtures(source, source);
  render(shell("east"));
  const row = (await screen.findByText("Probe failed", {}, { timeout: 5000 })).closest("tr")!;
  expect(within(row).queryByRole("button", button)).toBeNull();
  fireEvent.click(row);
  expect(vi.mocked(apiGet).mock.calls.some(([path]) => path.includes("/pods/api"))).toBe(false);
}, 15000);

it.each(["", "other"])("does not offer the action for unverified Pod detail context %j", async source => {
  fixtures("east", source);
  render(shell("east"));
  fireEvent.click((await screen.findByRole("button", button)).closest("tr")!);
  const card = within(await screen.findByTestId("drawer-pods"));
  await card.findByRole("button", { name: "Container shell" });
  expect(card.queryByRole("button", button)).toBeNull();
}, 15000);
