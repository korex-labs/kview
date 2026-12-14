// @vitest-environment jsdom
import React from "react";
import { createTheme, getContrastRatio, ThemeProvider } from "@mui/material/styles";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiGet } from "../../../api";
import { ActiveContextProvider } from "../../../activeContext";
import { UserSettingsProvider } from "../../../settingsContext";
import { loadUserSettings } from "../../../settings";
import PodDrawer from "./PodDrawer";
import type { ContextualKeyboardAction } from "../../../keyboard/KeyboardProvider";
const keyboard = vi.hoisted(() => ({ actions: [] as ContextualKeyboardAction[] }));
vi.mock("../../../keyboard/KeyboardProvider", async (original) => ({
  ...await original<typeof import("../../../keyboard/KeyboardProvider")>(),
  useContextualKeyboardActions: (actions: ContextualKeyboardAction[]) => { keyboard.actions = actions; },
}));

vi.mock("../../../api", async (original) => ({ ...await original<typeof import("../../../api")>(), apiGet: vi.fn() }));
vi.mock("../../../utils/useResourceSignals", () => ({ default: () => [] }));
vi.mock("../../metrics/useMetricsStatus", () => ({ useMetricsStatus: () => null, isMetricsUsable: () => false }));
vi.mock("../../shared/ResourceTags", () => ({ ResourceDrawerTags: () => null }));
vi.mock("../../shared/ResourceMacros", () => ({ ResourceDrawerMacros: () => null }));
vi.mock("../../shared/ResourceDynamicLinks", () => ({ default: () => null }));
vi.mock("../../shared/ResourceIdentityDrawer", () => ({ default: () => null }));
vi.mock("../../shared/ResourceMapPanel", () => ({ default: () => null }));
vi.mock("../../shared/CodeBlock", () => ({ default: ({ code }: { code: string }) => <pre>{code}</pre> }));
vi.mock("../../shared/YamlEditDialog", () => ({ default: () => null }));
vi.mock("../../mutations/useResourceCapabilities", () => ({ useResourceCapabilities: () => ({ patch: false }), RBAC_DISABLED_REASON: "Denied" }));
vi.mock("../../mutations/useMutationDialog", () => ({ useMutationDialog: () => ({ open: vi.fn() }) }));
vi.mock("../poddisruptionbudgets/PodBudgets", () => ({ default: () => null }));
vi.mock("./PodActions", () => ({ default: () => null }));

const details = {
  summary: { uid: "fixture-pod-uid", name: "sample", namespace: "fixture", phase: "Running", ready: "1/1", restarts: 1 },
  conditions: [], lifecycle: {}, resources: { podSecurityContext: {} },
  containers: [{ name: "main", state: "Running" }, { name: "sidecar", state: "Running" }],
  metadata: { labels: {}, annotations: {} }, yaml: "",
};
class Socket {
  static instances: Socket[] = [];
  onmessage: ((event: { data: string | ArrayBuffer }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((event: { wasClean: boolean }) => void) | null = null;
  close = vi.fn();
  constructor(readonly url: string) { Socket.instances.push(this); }
  binaryType = "blob";
  message(text: string) {
    expect(this.binaryType).toBe("arraybuffer");
    this.onmessage?.({ data: new TextEncoder().encode(text).buffer });
  }
}
function Harness({ context = "fixture-a", token = "fixture-token", namespace = "fixture", podName = "sample", open = true, initialTab = "logs" as "logs" | "overview" } = {}) {
  return <ActiveContextProvider value={context}><UserSettingsProvider>
    <PodDrawer open={open} token={token} namespace={namespace} podName={podName} initialTab={initialTab} onClose={vi.fn()} />
  </UserSettingsProvider></ActiveContextProvider>;
}
const latest = () => Socket.instances[Socket.instances.length - 1];
const button = (name: string) => screen.getByRole("button", { name });
const follow = () => fireEvent.click(button("Follow"));
function select(label: string, option: string) {
  fireEvent.mouseDown(screen.getByRole("combobox", { name: label }));
  fireEvent.click(within(screen.getByRole("listbox")).getByRole("option", { name: option }));
  if (label === "Container") fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
}
beforeEach(() => {
  Socket.instances = [];
  vi.stubGlobal("WebSocket", Socket);
  vi.mocked(apiGet).mockImplementation(async path => ({ active: "fixture-a", item: { ...details,
    summary: { ...details.summary, name: String(path).split("/").pop() },
  } }));
});
afterEach(() => { cleanup(); localStorage.clear(); vi.resetAllMocks(); vi.unstubAllGlobals(); });

describe("Pod logs sources", () => {
  function exportFixture(single = false) {
    vi.mocked(apiGet).mockResolvedValue({ active: "fixture-a", item: { ...details,
      containers: single ? details.containers.slice(0, 1) : details.containers,
      initContainerNames: single ? [] : ["setup"], ephemeralContainers: single ? [] : [{ name: "debug" }],
    } });
  }

  it("merges selected streams in arrival order, retries one failure and ignores retired sources", async () => {
    exportFixture();
    const view = await act(async () => render(<Harness />));
    const main = latest();
    act(() => main.message("first"));
    select("Container", "Select all");
    expect(Socket.instances.map(s => new URL(s.url).searchParams.get("container"))).toEqual(["main", "sidecar", "setup", "debug"]);
    for (const socket of Socket.instances) expect(Object.fromEntries(new URL(socket.url).searchParams)).toMatchObject({
      follow: "1", previous: "0", tail: "100", uid: "fixture-pod-uid", context: "fixture-a", token: "fixture-token",
    });
    const [, sidecar, setup, debug] = Socket.instances;
    act(() => { sidecar.message('{"key":"value"}'); main.message("last"); });
    const output = () => view.container.ownerDocument.querySelector("pre code")?.textContent;
    expect(output()).toBe('[main] first\n[sidecar] {\n  "key": "value"\n}\n[main] last');
    fireEvent.change(screen.getByRole("textbox", { name: "Filter" }), { target: { value: "value" } });
    expect(screen.getByText("value", { selector: "mark" })).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox", { name: "Filter" }), { target: { value: "" } });
    act(() => { sidecar.onerror?.(); setup.onclose?.({ wasClean: true }); debug.message("still running"); });
    expect(output()).toContain("[debug] still running");
    const prefixColors = () => [...document.querySelectorAll<HTMLElement>("pre code span[style*='--log-source-']")].map(el => el.style.color);
    expect(new Set(prefixColors()).size).toBe(3);
    const mainColor = prefixColors()[0];
    const failed = screen.getByText(/sidecar: Log stream connection failed/).closest('[role="alert"]')!;
    fireEvent.click(within(failed as HTMLElement).getByRole("button", { name: "Retry" }));
    expect(Socket.instances).toHaveLength(5);
    const replacement = latest();
    select("Container", "sidecar");
    expect(replacement.close).toHaveBeenCalledOnce();
    act(() => { replacement.message("late"); sidecar.message("late"); main.message("retained"); });
    expect(output()).not.toContain("late");
    expect(output()).toContain("[main] first");
    expect(output()).toContain("[main] retained");
    expect(prefixColors()[0]).toBe(mainColor);
    expect(main.close).not.toHaveBeenCalled();
    view.unmount();
    expect(main.close).toHaveBeenCalledOnce();
    expect(debug.close).toHaveBeenCalledOnce();
  });

  it("uses the viewer selection for export without applying dialog edits to live sources", async () => {
    exportFixture();
    await act(async () => { render(<Harness />); });
    select("Container", "sidecar");
    const [main, sidecar] = Socket.instances;
    fireEvent.click(button("Download logs…"));
    const dialog = within(screen.getByRole("dialog", { name: "Download logs" }));
    expect((dialog.getByLabelText("sidecar (regular)") as HTMLInputElement).checked).toBe(true);
    expect((dialog.getByLabelText("setup (init)") as HTMLInputElement).checked).toBe(false);
    fireEvent.click(dialog.getByLabelText("main (regular)"));
    fireEvent.click(dialog.getByText("Cancel"));
    expect(Socket.instances).toHaveLength(2);
    expect(main.close).not.toHaveBeenCalled();
    expect(sidecar.close).not.toHaveBeenCalled();
    fireEvent.click(button("History"));
    expect(Socket.instances).toHaveLength(4);
    for (const socket of Socket.instances.slice(2)) expect(Object.fromEntries(new URL(socket.url).searchParams)).toMatchObject({ previous: "1", follow: "0" });
    select("Container", "main");
    select("Container", "sidecar");
    expect(screen.getByText("Select a container to view logs.")).toBeTruthy();
    expect(Socket.instances).toHaveLength(4);
    for (const socket of Socket.instances) expect(socket.close).toHaveBeenCalledOnce();
  });

  it("downloads selected instances with an authenticated query without interrupting the viewer", async () => {
    exportFixture();
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response("archive", { headers: {
      "Content-Type": "application/zip", "Content-Disposition": 'attachment; filename="evidence.zip"', "X-Kview-Export-Partial": "true",
    } }));
    vi.stubGlobal("fetch", request);
    const objectURL = vi.fn(() => "blob:fixture");
    class DownloadURL extends URL { static createObjectURL = objectURL; static revokeObjectURL = vi.fn(); }
    vi.stubGlobal("URL", DownloadURL);
    let downloaded = "";
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { downloaded = this.download; });
    try {
      await act(async () => { render(<Harness />); });
      const socket = latest();
      act(() => socket.message("match before"));
      fireEvent.change(screen.getByLabelText("Filter"), { target: { value: "match" } });
      fireEvent.click(button("Download logs…"));
      const dialog = within(screen.getByRole("dialog", { name: "Download logs" }));
      expect((dialog.getByLabelText("main (regular)") as HTMLInputElement).checked).toBe(true);
      fireEvent.click(dialog.getByLabelText("Select all"));
      select("Instance", "Both");
      fireEvent.change(dialog.getByLabelText("Lines per instance"), { target: { value: "100001" } });
      expect(dialog.getByText("Download").closest("button")?.disabled).toBe(true);
      fireEvent.change(dialog.getByLabelText("Lines per instance"), { target: { value: "650" } });
      await act(async () => fireEvent.click(dialog.getByText("Download")));
      expect(downloaded).toBe("evidence.zip");
      expect(objectURL).toHaveBeenCalledOnce();
      expect(dialog.getByRole("alert").textContent).toContain("Partial archive");
      const [path, options] = request.mock.calls[0];
      const url = new URL(String(path), location.origin);
      expect(url.pathname).toBe("/api/namespaces/fixture/pods/sample/logs/download");
      expect(url.searchParams.getAll("container")).toEqual(["main", "sidecar", "setup", "debug"]);
      expect(Object.fromEntries(url.searchParams)).toEqual({ uid: "fixture-pod-uid", instance: "both", range: "lines", lines: "650", container: "debug" });
      expect(options?.headers).toEqual({ Authorization: "Bearer fixture-token", "X-Kview-Context": "fixture-a" });
      act(() => socket.message("match after"));
      fireEvent.click(dialog.getByText("Close"));
      expect(screen.getAllByText("match", { selector: "mark" })).toHaveLength(2);
      expect(button("Follow").getAttribute("aria-pressed")).toBe("true");
      expect(Socket.instances).toHaveLength(1);
      expect(socket.close).not.toHaveBeenCalled();
    } finally { click.mockRestore(); }
  });

  it("sends a fixed preset interval, allows retry after error and aborts on context change", async () => {
    exportFixture(true);
    let resolve!: (response: Response) => void;
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(null, { status: 413 }))
      .mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    vi.stubGlobal("fetch", request);
    const view = await act(async () => render(<Harness />));
    fireEvent.click(button("Download logs…"));
    const dialog = within(screen.getByRole("dialog", { name: "Download logs" }));
    select("Range", "Last 15m");
    const before = Date.now();
    await act(async () => fireEvent.click(dialog.getByText("Download")));
    const params = new URL(String(request.mock.calls[0][0]), location.origin).searchParams;
    const end = Date.parse(params.get("to")!);
    expect(end).toBeGreaterThanOrEqual(before);
    expect(end).toBeLessThanOrEqual(Date.now());
    expect(end - Date.parse(params.get("from")!)).toBe(15 * 60000);
    expect(params.has("lines")).toBe(false);
    expect(dialog.getByRole("alert").textContent).toContain("smaller log range");
    select("Range", "All available");
    fireEvent.click(dialog.getByText("Download"));
    expect(Object.fromEntries(new URL(String(request.mock.calls[1][0]), location.origin).searchParams)).toEqual({
      uid: "fixture-pod-uid", container: "main", instance: "current", range: "all",
    });
    await act(async () => view.rerender(<Harness context="fixture-b" />));
    expect(request.mock.calls[1][1]?.signal?.aborted).toBe(true);
    const late = new Response("old context");
    await act(async () => resolve(late));
    expect(late.bodyUsed).toBe(false);
    expect(screen.queryByRole("dialog", { name: "Download logs" })).toBeNull();
  });

  it("fixes a single container, validates custom times and discards a late cancelled download", async () => {
    exportFixture(true);
    let resolve!: (response: Response) => void;
    const request = vi.fn<typeof fetch>().mockImplementation(() => new Promise(done => { resolve = done; }));
    vi.stubGlobal("fetch", request);
    await act(async () => { render(<Harness />); });
    fireEvent.click(button("History"));
    const socket = latest();
    fireEvent.click(button("Download logs…"));
    const dialog = within(screen.getByRole("dialog", { name: "Download logs" }));
    expect(dialog.queryByRole("checkbox")).toBeNull();
    select("Range", "Custom interval");
    expect(dialog.getByText("Download").closest("button")?.disabled).toBe(true);
    const from = "2026-03-04T09:00", to = "2026-03-04T10:00";
    fireEvent.change(dialog.getByLabelText("From"), { target: { value: from } });
    fireEvent.change(dialog.getByLabelText("To"), { target: { value: from } });
    expect(dialog.getByLabelText("To").getAttribute("aria-invalid")).toBe("true");
    expect(dialog.getByText("Choose an end time after From.")).toBeTruthy();
    expect(dialog.getByText("Download").closest("button")?.disabled).toBe(true);
    expect(request).not.toHaveBeenCalled();
    fireEvent.change(dialog.getByLabelText("To"), { target: { value: to } });
    expect(dialog.queryByText("Choose an end time after From.")).toBeNull();
    fireEvent.click(dialog.getByText("Download"));
    expect(Object.fromEntries(new URL(String(request.mock.calls[0][0]), location.origin).searchParams)).toEqual({
      uid: "fixture-pod-uid", container: "main", instance: "previous", range: "time", from: new Date(from).toISOString(), to: new Date(to).toISOString(),
    });
    fireEvent.click(dialog.getByText("Cancel"));
    expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true);
    const response = new Response("late");
    await act(async () => resolve(response));
    expect(response.bodyUsed).toBe(false);
    expect(socket.close).not.toHaveBeenCalled();
    expect(Socket.instances).toHaveLength(2);
  });

  it("starts only on Logs and the L action does not duplicate sockets", async () => {
    await act(async () => { render(<Harness initialTab="overview" />); });
    expect(Socket.instances).toHaveLength(0);
    const openLogs = () => keyboard.actions.find((action) => action.id === "drawer.tab.logs")!.run();
    act(() => { openLogs(); });
    expect(Socket.instances).toHaveLength(1);
    act(() => { openLogs(); });
    expect(Socket.instances).toHaveLength(1);
    for (const name of ["Current", "Follow", "Pretty JSON", "Wrap"]) {
      expect(button(name).getAttribute("aria-pressed")).toBe("true");
    }
    fireEvent.click(screen.getByRole("tab", { name: "Overview" }));
    expect(latest().close).toHaveBeenCalledOnce();
    act(() => { openLogs(); });
    expect(Socket.instances).toHaveLength(2);
  });

  it("keeps display edits connection-free and preserves preferences on Lines/source/container changes", async () => {
    await act(async () => { render(<Harness />); });
    const first = latest();
    act(() => first.message("match [literal]\nother"));
    fireEvent.change(screen.getByRole("textbox", { name: "Filter" }), { target: { value: "[literal]" } });
    fireEvent.click(button("Pretty JSON"));
    fireEvent.click(button("Wrap"));
    expect(Socket.instances).toHaveLength(1);
    expect(screen.getByText("[literal]", { selector: "mark" }).closest("code")?.textContent).toBe("match [literal]");
    expect(screen.queryByText("other")).toBeNull();
    follow();
    expect(first.close).toHaveBeenCalledOnce();
    expect(screen.getByText("[literal]", { selector: "mark" }).closest("code")?.textContent).toBe("match [literal]");
    select("Lines", "1000");
    expect(Socket.instances).toHaveLength(2);
    expect(Object.fromEntries(new URL(latest().url).searchParams)).toMatchObject({ tail: "1000", follow: "0" });
    for (const name of ["Follow", "Pretty JSON", "Wrap"]) expect(button(name).getAttribute("aria-pressed")).toBe("false");
    select("Container", "main");
    select("Container", "sidecar");
    expect(Socket.instances).toHaveLength(3);
    expect(button("Follow").getAttribute("aria-pressed")).toBe("false");
    for (const name of ["Pretty JSON", "Wrap"]) expect(button(name).getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(button("History"));
    expect(Socket.instances).toHaveLength(4);
    expect(button("Follow").getAttribute("aria-pressed")).toBe("false");
    expect(button("Pretty JSON").getAttribute("aria-pressed")).toBe("false");
    expect(button("Wrap").getAttribute("aria-pressed")).toBe("false");
    expect((screen.getByRole("textbox", { name: "Filter" }) as HTMLInputElement).value).toBe("[literal]");
    expect(Object.fromEntries(new URL(latest().url).searchParams)).toMatchObject({ tail: "1000", follow: "0", previous: "1" });
    fireEvent.click(button("Current"));
    expect(Object.fromEntries(new URL(latest().url).searchParams)).toMatchObject({ tail: "1000", follow: "1", previous: "0" });
  });

  it("expands filtered matches from the growing buffer without reopening the socket", async () => {
    await act(async () => { render(<Harness />); });
    const socket = latest();
    const toggle = button("Match context");
    expect(toggle.hasAttribute("disabled")).toBe(true);
    act(() => socket.message("hidden\nbefore 1\nbefore 2\nbefore 3\nMATCH"));
    fireEvent.change(screen.getByRole("textbox", { name: "Filter" }), { target: { value: "match" } });
    const output = screen.getByText("MATCH").closest("pre")!;
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(toggle);
    act(() => socket.message("after"));
    expect(output.textContent).toBe("… 1 line hidden …\nbefore 1\nbefore 2\nbefore 3\nMATCH\nafter");
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(toggle);
    expect(output.textContent).toBe("MATCH");
    expect(Socket.instances).toHaveLength(1);
    expect(socket.close).not.toHaveBeenCalled();
  });

  it("marks literal hits but not context or gap labels in live and previous logs", async () => {
    await act(async () => { render(<Harness />); });
    fireEvent.click(button("Pretty JSON"));
    const input = screen.getByRole("textbox", { name: "Filter" });
    const filter = (value: string) => fireEvent.change(input, { target: { value } });
    const marks = () => Array.from(document.querySelectorAll("code mark"), el => el.textContent);
    act(() => latest().message("skip\na\nb\nc\nHiDdEn HIDDEN"));
    filter(" hidden ");
    fireEvent.click(button("Match context"));
    expect(document.querySelector("code")?.textContent).toContain("… 1 line hidden …");
    expect(marks()).toEqual(["HiDdEn", "HIDDEN"]);
    act(() => latest().message("İ <img> [a.] [A.]"));
    filter(" [A.] ");
    expect(marks()).toEqual(["[a.]", "[A.]"]);
    expect(document.querySelector("code img")).toBeNull();
    fireEvent.click(button("History"));
    act(() => latest().message("previous [a.]"));
    expect(marks()).toEqual(["[a.]"]);
    filter("   ");
    expect(marks()).toEqual([]);
    expect(Socket.instances).toHaveLength(2);
  });

  it.each(["dark", "light"] as const)("keeps Pretty JSON separators transparent in %s mode", async mode => {
    await act(async () => { render(<ThemeProvider theme={createTheme({ palette: { mode } })}><Harness /></ThemeProvider>); });
    act(() => latest().message('{"msg":"ready","n":2,"ok":true,"err":null}'));
    const tokens = () => Array.from(document.querySelectorAll("pre code span")).filter(s => !s.childElementCount);
    const colons = () => tokens().filter(s => s.textContent === ":");
    await waitFor(() => expect(colons()).toHaveLength(4));
    for (const colon of colons()) expect(getComputedStyle(colon).backgroundColor).toBe("rgba(0, 0, 0, 0)");
    if (mode === "dark") {
      for (const text of ['"msg"', '"ready"', "2", "true", "null", ":", "{"]) {
        const color = getComputedStyle(tokens().find(s => s.textContent === text)!).color;
        expect(getContrastRatio(color, "#151821"), text).toBeGreaterThanOrEqual(7);
      }
    }
  });

  it("projects a raw JSON match across Pretty spacing and syntax tokens", async () => {
    await act(async () => { render(<Harness />); });
    act(() => latest().message('{"ok":true,"other":false}'));
    fireEvent.change(screen.getByRole("textbox", { name: "Filter" }), { target: { value: '"OK":TRUE' } });
    await waitFor(() => expect(document.querySelectorAll("pre code mark").length).toBeGreaterThan(1));
    const code = document.querySelector("pre code")!;
    expect(code.textContent).toBe('{\n  "ok": true,\n  "other": false\n}');
    expect(getComputedStyle(code.closest("pre")!).textShadow).toBe("none");
    expect(getComputedStyle(code).textShadow).toBe("none");
    const marks = Array.from(code.querySelectorAll("mark"));
    expect(marks.map(mark => mark.textContent).join("")).toBe('"ok": true');
    const selection = document.createRange();
    selection.selectNodeContents(code);
    expect(selection.toString()).toBe(code.textContent);
    expect(Socket.instances).toHaveLength(1);
  });

  it("changes font size without reconnecting, clearing payload, or replacing the scroll body", async () => {
    await act(async () => { render(<Harness />); });
    const socket = latest();
    act(() => socket.message("font-zoom-evidence"));
    const pre = screen.getByText("font-zoom-evidence").closest("pre")!;
    const scroll = pre.parentElement!;
    scroll.scrollTop = 31;
    const overlay = screen.getByRole("group", { name: "Text viewer font size" });
    expect(overlay.parentElement).toBe(scroll.parentElement);
    expect(getComputedStyle(overlay).position).toBe("absolute");
    expect(getComputedStyle(scroll).paddingBottom).toBe("52px");
    expect(overlay.textContent).toBe("");
    fireEvent.click(button("Increase text size"));
    expect(pre.style.fontSize).toBe("14px");
    expect(screen.getByText("font-zoom-evidence").closest("pre")!.parentElement).toBe(scroll);
    expect(scroll.scrollTop).toBe(31);
    expect(Socket.instances).toHaveLength(1);
    expect(socket.close).not.toHaveBeenCalled();
    expect(button("Follow").getAttribute("aria-pressed")).toBe("true");
    expect(loadUserSettings().logs).toEqual({ lines: 100, pretty: true, wrap: true });
  });

  it("persists display preferences across Pods, drawer reopen, and a fresh settings provider", async () => {
    const view = await act(async () => render(<Harness />));
    select("Lines", "500");
    fireEvent.click(button("Pretty JSON"));
    fireEvent.click(button("Wrap"));
    fireEvent.click(button("History"));
    expect(loadUserSettings().logs).toEqual({ lines: 500, pretty: false, wrap: false });
    const assertPreferences = () => {
      expect(screen.getByRole("combobox", { name: "Lines" }).textContent).toBe("500");
      for (const name of ["Pretty JSON", "Wrap"]) expect(button(name).getAttribute("aria-pressed")).toBe("false");
      expect(Object.fromEntries(new URL(latest().url).searchParams)).toMatchObject({ tail: "500", previous: "0", follow: "1" });
    };
    await act(async () => view.rerender(<Harness podName="another-pod" />));
    assertPreferences();
    await act(async () => view.rerender(<Harness podName="another-pod" open={false} />));
    await act(async () => view.rerender(<Harness podName="another-pod" />));
    assertPreferences();
    view.unmount();
    await act(async () => { render(<Harness podName="fresh-pod" />); });
    assertPreferences();
  });

  it.each(["error", "eof"])("does not reconnect on %s or local edits, but permits Retry", async (outcome) => {
    await act(async () => { render(<Harness />); });
    const socket = latest();
    act(() => { if (outcome === "error") socket.onerror?.(); else socket.onclose?.({ wasClean: true }); });
    fireEvent.click(button("Pretty JSON"));
    fireEvent.click(button("Wrap"));
    expect(Socket.instances).toHaveLength(1);
    fireEvent.click(button("Retry"));
    expect(Socket.instances).toHaveLength(2);
  });

  it("opens current and previous with bounded options, clears evidence, and ignores stale socket events", async () => {
    await act(async () => { render(<Harness />); });
    expect(Socket.instances).toHaveLength(1);
    const current = latest();
    const url = new URL(current.url);
    expect(url.pathname).toBe("/api/namespaces/fixture/pods/sample/logs/ws");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ context: "fixture-a", container: "main", tail: "100", follow: "1", previous: "0", uid: "fixture-pod-uid" });
    act(() => current.message("current-evidence"));
    expect(screen.getByText("current-evidence")).toBeTruthy();
    fireEvent.click(button("History"));
    expect(current.close).toHaveBeenCalledOnce();
    expect(screen.queryByText("current-evidence")).toBeNull();
    expect((button("Follow") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText(/Previous reads the last terminated instance/)).toBeNull();
    const previous = latest();
    expect(Object.fromEntries(new URL(previous.url).searchParams)).toMatchObject({ previous: "1", follow: "0", container: "main", uid: "fixture-pod-uid" });
    act(() => { current.message("stale-evidence"); current.onerror?.(); current.onclose?.({ wasClean: false }); previous.message("previous-evidence"); });
    expect(screen.queryByText("stale-evidence")).toBeNull();
    expect(screen.queryByText(/connection failed|closed unexpectedly/)).toBeNull();
    act(() => previous.onclose?.({ wasClean: true }));
    expect(screen.getByText("Previous container logs loaded.")).toBeTruthy();
    expect(screen.getByText("previous-evidence")).toBeTruthy();
    fireEvent.click(button("Current"));
    expect(screen.queryByText("previous-evidence")).toBeNull();
    expect(screen.queryByText("Previous container logs loaded.")).toBeNull();
    expect(button("Follow").getAttribute("aria-pressed")).toBe("true");
  });

  it("resets on container/tail changes and stops when leaving Logs", async () => {
    await act(async () => { render(<Harness />); });
    const first = latest();
    act(() => first.message("old-container"));
    select("Container", "main");
    select("Container", "sidecar");
    expect(first.close).toHaveBeenCalledOnce();
    expect(screen.queryByText("old-container")).toBeNull();
    const second = latest();
    expect(new URL(second.url).searchParams.get("container")).toBe("sidecar");
    select("Lines", "5000");
    expect(second.close).toHaveBeenCalledOnce();
    const third = latest();
    expect(new URL(third.url).searchParams.get("tail")).toBe("5000");
    fireEvent.click(screen.getByRole("tab", { name: "Overview" }));
    expect(third.close).toHaveBeenCalledOnce();
  });

  it.each(["context", "namespace", "podName", "token", "open"] as const)("retires sockets on %s change and unmount", async (dimension) => {
    const view = await act(async () => render(<Harness />));
    const old = latest();
    act(() => old.message("old-identity"));
    vi.mocked(apiGet).mockResolvedValue({ active: dimension === "context" ? "fixture-b" : "fixture-a", item: {
      ...details, summary: { ...details.summary, name: dimension === "podName" ? "fixture-b" : "sample",
        namespace: dimension === "namespace" ? "fixture-b" : "fixture" },
    } });
    const changed = dimension === "open" ? { open: false } : { [dimension]: "fixture-b" };
    await act(async () => view.rerender(<Harness {...changed} />));
    expect(old.close).toHaveBeenCalledOnce();
    act(() => { old.message("late-identity"); old.onerror?.(); old.onclose?.({ wasClean: true }); });
    expect(screen.queryByText("old-identity")).toBeNull();
    expect(screen.queryByText("late-identity")).toBeNull();
    if (dimension !== "open") {
      const next = latest();
      const url = new URL(next.url);
      expect(url.searchParams.get("context")).toBe(dimension === "context" ? "fixture-b" : "fixture-a");
      expect(url.pathname).toBe(`/api/namespaces/${dimension === "namespace" ? "fixture-b" : "fixture"}/pods/${dimension === "podName" ? "fixture-b" : "sample"}/logs/ws`);
      view.unmount();
      expect(next.close).toHaveBeenCalledOnce();
    }
  });

  it("flushes bursts in arrival order and discards queued rows after a source change", async () => {
    const view = await act(async () => render(<Harness />));
    const source = latest();
    vi.useFakeTimers();
    try {
      act(() => { for (let i = 0; i < 10; i++) source.message(`row-${i}`); });
      const output = () => document.querySelector("pre code")?.textContent;
      expect(output()).not.toContain("row-9");
      act(() => { vi.advanceTimersByTime(16); });
      expect(output()).toBe(Array.from({ length: 10 }, (_, i) => `row-${i}`).join("\n"));
      act(() => { for (let i = 0; i < 10; i++) source.message(`retired-${i}`); });
      fireEvent.click(button("History"));
      act(() => { latest().message("previous"); vi.advanceTimersByTime(32); });
      expect(output()).toBe("previous");
      view.unmount();
    } finally { vi.useRealTimers(); }
  });

  it("keeps previous-container failures visible and permits an explicit retry", async () => {
    await act(async () => { render(<Harness />); });
    fireEvent.click(button("History"));
    const failed = latest();
    expect(new URL(failed.url).searchParams.get("framing")).toBe("binary");
    const data = JSON.stringify({ __kviewLogStream: true, type: "error", message: "previous terminated container not found" });
    act(() => failed.message(data));
    expect(JSON.parse(document.querySelector("pre code")!.textContent!)).toEqual(JSON.parse(data));
    expect(screen.queryByText(/Log stream failed:/)).toBeNull();
    act(() => failed.message("хвост 🌍"));
    expect(document.querySelector("pre code")?.textContent).toContain("хвост 🌍");
    act(() => {
      failed.onmessage?.({ data });
      failed.onclose?.({ wasClean: false });
    });
    expect(screen.getByText("Log stream failed: previous terminated container not found")).toBeTruthy();
    expect(screen.queryByText("Previous container logs loaded.")).toBeNull();
    fireEvent.click(button("Retry"));
    expect(latest()).not.toBe(failed);
    expect(screen.queryByText(/Log stream failed:/)).toBeNull();
  });

  it("does not silently truncate Select all for a Pod above the connection limit", async () => {
    vi.mocked(apiGet).mockResolvedValue({ active: "fixture-a", item: { ...details,
      containers: Array.from({ length: 9 }, (_, i) => ({ name: `worker-${i}` })),
    } });
    await act(async () => { render(<Harness />); });
    fireEvent.mouseDown(screen.getByRole("combobox", { name: "Container" }));
    const list = within(screen.getByRole("listbox"));
    expect(list.getByRole("option", { name: "Select all (limit 8)" }).getAttribute("aria-disabled")).toBe("true");
    for (let i = 1; i < 8; i++) fireEvent.click(list.getByRole("option", { name: `worker-${i}` }));
    expect(list.getByRole("option", { name: "worker-8" }).getAttribute("aria-disabled")).toBe("true");
    expect(Socket.instances).toHaveLength(8);
  });

  it("never opens a socket against a new context until matching details arrive", async () => {
    const view = await act(async () => render(<Harness />));
    const old = latest();
    select("Container", "sidecar");
    const sidecar = latest();
    let resolve!: (value: unknown) => void;
    vi.mocked(apiGet).mockReturnValueOnce(new Promise(done => { resolve = done; }));
    await act(async () => view.rerender(<Harness context="fixture-b" />));
    expect(old.close).toHaveBeenCalledOnce();
    expect(sidecar.close).toHaveBeenCalledOnce();
    expect(Socket.instances).toHaveLength(2);
    await act(async () => resolve({ active: "fixture-a", item: details }));
    expect(Socket.instances).toHaveLength(2);
  });

  it("does not start a log read without a verified Pod UID", async () => {
    vi.mocked(apiGet).mockResolvedValue({ active: "fixture-a", item: { ...details, summary: { ...details.summary, uid: "" } } });
    await act(async () => { render(<Harness />); });
    expect((button("Follow") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(button("History"));
    expect((button("Follow") as HTMLButtonElement).disabled).toBe(true);
    expect(Socket.instances).toHaveLength(0);
  });

  it("waits for verified details and a container before automatically opening logs", async () => {
    let resolve!: (value: unknown) => void;
    vi.mocked(apiGet).mockReturnValueOnce(new Promise((yes) => { resolve = yes; }));
    const view = await act(async () => render(<Harness />));
    expect(Socket.instances).toHaveLength(0);
    await act(async () => resolve({ active: "fixture-a", item: details }));
    expect(Socket.instances).toHaveLength(1);
    expect(new URL(latest().url).searchParams.get("uid")).toBe("fixture-pod-uid");
    view.unmount();
    vi.mocked(apiGet).mockResolvedValue({ active: "fixture-a", item: { ...details, containers: [] } });
    await act(async () => { render(<Harness />); });
    expect(Socket.instances).toHaveLength(1);
  });

  it("aborts a pending detail read on unmount without opening a socket", async () => {
    let resolve!: (value: unknown) => void;
    vi.mocked(apiGet).mockReturnValueOnce(new Promise((yes) => { resolve = yes; }));
    const view = await act(async () => render(<Harness />));
    const signal = vi.mocked(apiGet).mock.calls[0][2]?.signal;
    view.unmount();
    expect(signal?.aborted).toBe(true);
    await act(async () => resolve({ active: "fixture-a", item: details }));
    expect(Socket.instances).toHaveLength(0);
  });

  it.each(["resolve", "reject"])("aborts detail reads and ignores late %s across contexts", async (outcome) => {
    let resolve!: (value: unknown) => void;
    let reject!: (reason: Error) => void;
    vi.mocked(apiGet).mockReturnValueOnce(new Promise((yes, no) => { resolve = yes; reject = no; }));
    const view = await act(async () => render(<Harness />));
    vi.mocked(apiGet).mockResolvedValue({ active: "fixture-b", item: details });
    const options = vi.mocked(apiGet).mock.calls[0][2];
    expect(options?.headers).toEqual({ "X-Kview-Context": "fixture-a" });
    await act(async () => view.rerender(<Harness context="fixture-b" />));
    expect(options?.signal?.aborted).toBe(true);
    await act(async () => {
      if (outcome === "resolve") resolve({ item: { ...details, summary: { ...details.summary, uid: "obsolete-uid" } } });
      else reject(new Error("obsolete-detail-error"));
    });
    expect(screen.queryByText(/obsolete-detail-error/)).toBeNull();
    expect(Object.fromEntries(new URL(latest().url).searchParams)).toMatchObject({ context: "fixture-b", uid: "fixture-pod-uid" });
    view.unmount();
    expect(vi.mocked(apiGet).mock.calls[1][2]?.signal?.aborted).toBe(true);
  });
});
