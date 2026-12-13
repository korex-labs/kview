// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { apiGet } from "../../api";
import { apiDelete } from "../../sessionsApi";
import { emitFocusPortForwardsTab } from "../../activityEvents";
import KeyboardProvider, { useKeyboardScope } from "../../keyboard/KeyboardProvider";
import { defaultKeyboardSettings } from "../../settings";
import { UserSettingsProvider } from "../../settingsContext";
import { LocalTerminalMenu, LocalTerminalProvider } from "./localTerminals";
import ActivityPanel from "./ActivityPanel";
import { overflowOnlyTabsProps, reservedSlotsTabsProps } from "../../theme/tabTokens";

vi.mock("../../api", async (original) => ({ ...await original<typeof import("../../api")>(), apiGet: vi.fn() }));
vi.mock("../../sessionsApi", async (original) => ({ ...await original<typeof import("../../sessionsApi")>(), apiDelete: vi.fn() }));
vi.mock("../../connectionState", () => ({ useConnectionState: () => ({ health: "healthy", backendHealth: "healthy", clusterHealth: "healthy" }) }));
vi.mock("../../utils/usePageVisible", () => ({ default: () => true }));
vi.mock("../../investigationSnapshots", () => ({ listInvestigationSnapshots: () => Promise.resolve([]) }));
vi.mock("./DeferredTerminalSessionView", async (original) => {
  const { default: Session } = await original<typeof import("./DeferredTerminalSessionView")>();
  return { default: (props: React.ComponentProps<typeof Session>) => props.id === "pod-session"
    ? <Session {...props} />
    : <textarea aria-label={`Terminal ${props.id}`} data-active={props.active} data-focus-nonce={props.focusNonce} /> };
});

const xterms = vi.hoisted(() => new Map<HTMLTextAreaElement, { input(data: string): void; writes: string[] }>());
vi.mock("@xterm/xterm", () => ({ Terminal: class {
  cols = 80;
  textarea = document.createElement("textarea");
  writes: string[] = [];
  loadAddon() {}
  open(host: HTMLElement) { this.textarea.className = "xterm-helper-textarea"; host.appendChild(this.textarea); }
  focus() { this.textarea.focus(); }
  onData(input: (data: string) => void) {
    xterms.set(this.textarea, { input, writes: this.writes });
    return { dispose: () => xterms.delete(this.textarea) };
  }
  onResize() { return { dispose() {} }; }
  write(text: string) { this.writes.push(text); }
  dispose() { this.textarea.remove(); }
} }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));

afterEach(() => { cleanup(); localStorage.clear(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.resetAllMocks(); });

it("keeps independent local streams and drafts across navigation and cancels only the intended request", async () => {
  vi.mocked(apiGet).mockResolvedValue({ items: [] });
  const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
  const requests: RequestInit[] = [];
  vi.stubGlobal("fetch", vi.fn((url: string, init: RequestInit) => {
    expect(url).toBe("/api/console/run");
    requests.push(init);
    return Promise.resolve(new Response(new ReadableStream<Uint8Array>({ start(controller) { streams.push(controller); } })));
  }));
  const shell = (context: string, namespace: string, covered = false, token = "fixture") => (
    <UserSettingsProvider><LocalTerminalProvider key={token}>
      <LocalTerminalMenu context={context} namespace={namespace} onReveal={() => {}} />
      <div hidden={covered}><ActivityPanel token={token} initialOpen={false} covered={covered} /></div>
    </LocalTerminalProvider></UserSettingsProvider>
  );
  const prompt = () => screen.getByRole("textbox", { name: "Local command" }) as HTMLTextAreaElement;
  async function select(name: string | RegExp) {
    fireEvent.click(screen.getByRole("button", { name: "Local terminals" }));
    await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name })); });
    const selected = await screen.findByRole("textbox", { name: "Local command" });
    await waitFor(() => expect(document.activeElement).toBe(selected));
  }
  function type(text: string) { act(() => xterms.get(prompt())!.input(text)); }
  function run(line: string) { type(line); type("\r"); }
  async function chunk(index: number, raw: string) {
    await act(async () => { streams[index].enqueue(new TextEncoder().encode(raw)); });
  }
  try {
    const view = render(shell("east", "blue"));
    await select("New Terminal");
    const east = xterms.get(prompt())!;
    expect(east.writes.join("").split("\x1b").join("").replace(/\[\d+m/g, "")).toContain("east/blue $: ");
    type("\x1b[200~k get\rpos -wx\x1b[201~"); // bracketed multiline paste
    expect(requests).toHaveLength(0);
    type("\x7f"); type("\x1b[D"); type("\x1b[D"); type("\x1b[D"); type("\x1b[D");
    type("d"); type("\r");
    type("draft for east");
    fireEvent.click(screen.getByRole("button", { name: "Collapse activity panel" }));
    await chunk(0, '{"type":"stdout","text":"ea');
    view.rerender(shell("west", "", true));
    await chunk(0, 'st-only"}\n');
    view.rerender(shell("west", ""));
    await select("New Terminal");
    run("kubectl get services");
    expect(requests.map(r => [new Headers(r.headers).get("X-Kview-Context"), JSON.parse(String(r.body))])).toEqual([
      ["east", { namespace: "blue", line: "k get pods -w" }], ["west", { namespace: "", line: "kubectl get services" }],
    ]);
    expect(new Headers(requests[0].headers).get("Authorization")).toBe("Bearer fixture");
    expect(xterms.get(prompt())!.writes.join("")).not.toContain("east-only");
    act(() => east.input("hidden input"));
    await select(/^Local 1/);
    expect(xterms.get(prompt())).toBe(east);
    expect(east.writes.filter(text => text === "east-only")).toHaveLength(1);
    expect(requests[0].signal?.aborted).toBe(false);
    type("\x03");
    expect(east.writes[east.writes.length - 1]).toContain("draft for east\x1b7");
    expect(requests[0].signal?.aborted).toBe(true);
    expect(requests[1].signal?.aborted).toBe(false);
    await chunk(0, '{"type":"stdout","text":"late"}\n');
    expect(east.writes.join("")).not.toContain("late");
    const west = screen.getByRole("tab", { name: /^Local 2/ });
    fireEvent.click(within(west).getByRole("button", { name: "Close terminal" }));
    expect(requests[1].signal?.aborted).toBe(true);
    expect(screen.queryByRole("tab", { name: /^Local 2/ })).toBeNull();
    type("\x03"); // Clear the restored draft.
    run("k help");
    await chunk(2, JSON.stringify({ type: "stderr", text: "\x1b]52;c;payload\x07\n\x9b6n" }) + '\n{"type":"exit","code":1}\n');
    expect(east.writes).toContain("]52;c;payload\n6n");
    expect(screen.getByText("Exited 1").getAttribute("role")).toBe("status");
    expect(east.writes.join("")).not.toContain("[exit 1]");
    run("k get pods");
    expect(new Headers(requests[3].headers).get("X-Kview-Context")).toBe("east");
    view.rerender(shell("west", "", false, "replacement"));
    expect(requests[3].signal?.aborted).toBe(true);
    await select("New Terminal");
    run("k get pods");
    await select("New Terminal");
    type("x"); type("\x01"); type("\x04"); // Delete under the cursor, do not exit yet.
    expect(screen.getByRole("tab", { name: /^Local 2/ })).toBeTruthy();
    type("\x04"); // EOF at an empty prompt closes only this tab.
    expect(screen.queryByRole("tab", { name: /^Local 2/ })).toBeNull();
    expect(requests[4].signal?.aborted).toBe(false);
    expect(screen.getByRole("button", { name: "Collapse activity panel" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Maximize activity panel" }));
    fireEvent.click(within(screen.getByRole("tab", { name: /^Local 1/ })).getByRole("button", { name: "Close terminal" }));
    expect(document.activeElement).toBe(await screen.findByRole("button", { name: "Expand activity panel" }));
    expect(requests[4].signal?.aborted).toBe(true);
    view.unmount();
  } finally { vi.unstubAllGlobals(); }
});

function DrawerScope({ onEscape }: { onEscape: () => void }) {
  useKeyboardScope(React.useMemo(() => ({
    id: "drawer", label: "Drawer", kind: "drawer" as const, suppressGlobalShortcuts: true, onEscape,
  }), [onEscape]));
  return null;
}

it("keeps maximized Escape local to panel controls and restores focus without resetting local or Pod sessions", async () => {
  vi.mocked(apiGet).mockImplementation(async path => ({ items: path === "/api/sessions" ? [
    { id: "pod-session", type: "terminal", title: "Pod shell", targetResource: "worker", status: "running" },
  ] : [] }) as never);
  let receivePodOutput: (event: { data: string }) => void;
  const connected = vi.fn();
  const closed = vi.fn();
  vi.stubGlobal("WebSocket", class {
    static OPEN = 1;
    readyState = 1;
    set onmessage(handler: (event: { data: string }) => void) { receivePodOutput = handler; }
    constructor(url: string) { connected(url); }
    send() {}
    close() { closed(); }
  });
  const heightChanged = vi.fn();
  const openChanged = vi.fn();
  const drawerEscape = vi.fn();
  const button = (name: string) => screen.getByRole("button", { name });
  try {
    await act(async () => { render(
      <KeyboardProvider settingsOpen={false} keyboardSettings={defaultKeyboardSettings()}
        onFocusGlobalSearch={vi.fn()} onSelectSection={vi.fn()} onOpenSettings={vi.fn()}>
        <DrawerScope onEscape={drawerEscape} />
        <UserSettingsProvider><LocalTerminalProvider>
          <LocalTerminalMenu context="east" namespace="blue" onReveal={() => {}} />
          <ActivityPanel token="fixture" initialHeight={317} onHeightChange={heightChanged} onOpenChange={openChanged} />
        </LocalTerminalProvider></UserSettingsProvider>
      </KeyboardProvider>
    ); });
    fireEvent.click(button("Local terminals"));
    fireEvent.click(screen.getByRole("menuitem", { name: "New Terminal" }));
    const local = await screen.findByRole("textbox", { name: "Local command" }) as HTMLTextAreaElement;
    const editor = xterms.get(local)!;
    act(() => editor.input("k get "));
    const panel = screen.getByTestId("activity-panel");
    const maximize = button("Maximize activity panel");
    fireEvent.click(maximize);
    expect(getComputedStyle(panel).top).toBe("0px");
    expect(getComputedStyle(panel).left).toBe("0px");
    act(() => local.focus());
    expect(fireEvent.keyDown(local, { key: "Escape" })).toBe(true);
    expect(document.activeElement).toBe(local);
    expect(drawerEscape).not.toHaveBeenCalled();
    expect(button("Restore activity panel")).toBe(maximize);
    const podTab = screen.getByRole("tab", { name: /Pod shell/ });
    fireEvent.click(podTab);
    const pod = await screen.findByRole("textbox");
    expect(pod).not.toBe(local);
    const podSession = xterms.get(pod as HTMLTextAreaElement);
    expect(podSession).toBeDefined();
    receivePodOutput!({ data: "pod output before restore" });
    act(() => podTab.focus());
    expect(document.activeElement).toBe(podTab);
    expect(fireEvent.keyDown(podTab, { key: "Escape" })).toBe(false);
    expect(drawerEscape).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(maximize);
    expect(getComputedStyle(panel).left).toBe("320px");
    expect(getComputedStyle(panel.lastElementChild!).height).toBe("317px");
    expect(document.documentElement.style.getPropertyValue("--bottom-panel-offset")).toBe("356px");
    expect(podTab.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("textbox")).toBe(pod);
    expect(xterms.get(pod as HTMLTextAreaElement)).toBe(podSession);
    fireEvent.click(screen.getByRole("tab", { name: /^Local 1/ }));
    expect(screen.getByRole("textbox", { name: "Local command" })).toBe(local);
    act(() => editor.input("pods"));
    expect(editor.writes[editor.writes.length - 1]).toContain("k get pods");
    expect(podSession!.writes.filter(text => text === "pod output before restore")).toHaveLength(1);
    expect(connected).toHaveBeenCalledTimes(1);
    expect(closed).not.toHaveBeenCalled();
    expect(heightChanged).not.toHaveBeenCalled();
    expect(openChanged).not.toHaveBeenCalled();
    fireEvent.click(maximize);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      '{"type":"stdout","text":"kind: List\\n"}\n{"type":"exit","code":0}\n'
    )));
    await act(async () => { editor.input(" -o yaml"); editor.input("\r"); });
    fireEvent.click(await screen.findByRole("button", { name: "View YAML" }));
    const dialog = screen.getByRole("dialog", { name: "YAML output" });
    expect(Number(getComputedStyle(dialog.closest(".MuiModal-root")!).zIndex)).toBeGreaterThan(Number(getComputedStyle(panel).zIndex));
    fireEvent.keyDown(within(dialog).getByRole("button", { name: "Close" }), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(drawerEscape).not.toHaveBeenCalled();
    expect(button("Restore activity panel")).toBe(maximize);
    const external = button("Local terminals");
    act(() => external.focus());
    expect(fireEvent.keyDown(external, { key: "Escape" })).toBe(false);
    expect(drawerEscape).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(external);
    expect(button("Restore activity panel")).toBe(maximize);
    fireEvent.click(button("Collapse activity panel"));
    expect(document.activeElement).toBe(button("Expand activity panel"));
    fireEvent.click(button("Expand activity panel"));
    expect(button("Maximize activity panel").getAttribute("aria-pressed")).toBe("false");
  } finally { vi.unstubAllGlobals(); }
});

it("uses explicit mobile overflow policies while preserving compact Activity navigation", async () => {
  expect(overflowOnlyTabsProps).toEqual({ variant: "scrollable", scrollButtons: "auto", allowScrollButtonsMobile: true });
  expect(reservedSlotsTabsProps).toEqual({ variant: "scrollable", scrollButtons: true, allowScrollButtonsMobile: true });
  vi.mocked(apiGet).mockResolvedValue({ items: [] });
  await act(async () => { render(<UserSettingsProvider><ActivityPanel token="fixture" initialOpen={false} /></UserSettingsProvider>); });
  const list = screen.getByRole("tablist", { name: "Activity sections" });
  const tabs = within(list).getAllByRole("tab");
  const strip = list.closest(".MuiTabs-root")!;
  expect(getComputedStyle(strip).minWidth).toBe("0px");
  expect(getComputedStyle(strip).flexShrink).toBe("1");
  expect(strip.querySelector(".MuiTabs-scrollableX")).not.toBeNull();
  expect(getComputedStyle(tabs[0]).minHeight).toBe("28px");
  act(() => tabs[0].focus());
  fireEvent.keyDown(tabs[0], { key: "End" });
  expect(document.activeElement).toBe(tabs[4]);
  fireEvent.click(tabs[4]);
  expect(tabs[4].getAttribute("aria-selected")).toBe("true");
  expect(screen.getByRole("button", { name: "Collapse activity panel" })).toBeTruthy();
  expect(screen.getByRole("tablist", { name: "Activity sections" })).toBe(list);
  await act(async () => {});
});

it.each(["Enter", " "])("activates session tabs with %j without activating a close button's parent", async (key) => {
  vi.mocked(apiGet).mockImplementation(async (path) => ({ items: path === "/api/sessions" ? [
    { id: "one", type: "terminal", title: "Shell one", status: "running" },
    { id: "two", type: "terminal", title: "Shell two", status: "running" },
  ] : [] }) as never);
  await act(async () => { render(<UserSettingsProvider><ActivityPanel token="fixture" /></UserSettingsProvider>); });
  await act(async () => { fireEvent.click(screen.getByRole("tab", { name: /^Terminals/ })); });
  const list = screen.getByRole("tablist", { name: "Terminal sessions" });
  const [first, second] = within(list).getAllByRole("tab");
  const one = screen.getByLabelText("Terminal one");
  const two = screen.getByLabelText("Terminal two");
  expect(second.tagName).toBe("DIV");
  act(() => first.focus());
  fireEvent.keyDown(first, { key: "ArrowRight" });
  expect(document.activeElement).toBe(second);
  expect(first.getAttribute("aria-selected")).toBe("true");
  const beforeActivation = Number(two.getAttribute("data-focus-nonce"));
  fireEvent.keyDown(second, { key });
  // MUI's non-native ButtonBase activates Enter on keydown and Space on keyup.
  expect(second.getAttribute("aria-selected")).toBe(key === "Enter" ? "true" : "false");
  fireEvent.keyUp(second, { key });
  expect(second.getAttribute("aria-selected")).toBe("true");
  expect(two.getAttribute("data-active")).toBe("true");
  expect(one.getAttribute("data-active")).toBe("false");
  expect(Number(two.getAttribute("data-focus-nonce"))).toBe(beforeActivation + 1);

  const close = within(first).getByRole("button", { name: "Close terminal" });
  expect(close.tagName).toBe("BUTTON");
  const closeRequest = vi.fn();
  window.addEventListener("kview-terminal-close-request", closeRequest);
  try {
    act(() => close.focus());
    const focusNonce = two.getAttribute("data-focus-nonce");
    fireEvent.keyDown(close, { key });
    expect(first.getAttribute("aria-selected")).toBe("false");
    fireEvent.keyUp(close, { key });
    expect(second.getAttribute("aria-selected")).toBe("true");
    expect(two.getAttribute("data-focus-nonce")).toBe(focusNonce);
    // jsdom does not synthesize native button clicks from keyboard events.
    // Deliver that browser click separately; the bubbling keys above must not
    // trigger the parent div's non-native keyboard activation.
    expect(closeRequest).not.toHaveBeenCalled();
    fireEvent.click(close);
    expect(closeRequest).toHaveBeenCalledTimes(1);
    expect((closeRequest.mock.calls[0][0] as CustomEvent).detail).toEqual({ id: "one" });
    expect(document.activeElement).toBe(close);
    expect(second.getAttribute("aria-selected")).toBe("true");
    expect(two.getAttribute("data-focus-nonce")).toBe(focusNonce);
    expect(screen.getByLabelText("Terminal one")).toBe(one);
    expect(screen.getByLabelText("Terminal two")).toBe(two);
    await act(async () => {});
  } finally {
    window.removeEventListener("kview-terminal-close-request", closeRequest);
  }
});

it("keeps session nodes mounted and close events separate from tab selection", async () => {
  vi.mocked(apiGet).mockImplementation(async (path) => ({ items: path === "/api/sessions" ? [
    { id: "one", type: "terminal", title: "Shell one", status: "running" },
    { id: "two", type: "terminal", title: "Shell two", status: "running" },
  ] : [] }) as never);
  await act(async () => { render(<UserSettingsProvider><ActivityPanel token="fixture" /></UserSettingsProvider>); });
  await act(async () => { fireEvent.click(screen.getByRole("tab", { name: /^Terminals/ })); });
  const list = screen.getByRole("tablist", { name: "Terminal sessions" });
  const tabs = within(list).getAllByRole("tab");
  const one = screen.getByLabelText("Terminal one");
  const two = screen.getByLabelText("Terminal two");
  expect(getComputedStyle(tabs[0]).minHeight).toBe("30px");
  expect(tabs[0].tagName).toBe("DIV"); // No button nested inside a button.
  fireEvent.click(tabs[1]);
  expect(two.getAttribute("data-active")).toBe("true");
  const focusNonce = two.getAttribute("data-focus-nonce");
  const close = within(tabs[0]).getByRole("button", { name: "Close terminal" });
  const closeRequest = vi.fn();
  window.addEventListener("kview-terminal-close-request", closeRequest);
  try {
    act(() => close.focus());
    fireEvent.click(close);
    expect(closeRequest).toHaveBeenCalledTimes(1);
    expect((closeRequest.mock.calls[0][0] as CustomEvent).detail).toEqual({ id: "one" });
    expect(document.activeElement).toBe(close);
    expect(tabs[1].getAttribute("aria-selected")).toBe("true");
    expect(two.getAttribute("data-focus-nonce")).toBe(focusNonce);
    fireEvent.click(screen.getByRole("tab", { name: "Logs" }));
    expect(screen.getByLabelText("Terminal one")).toBe(one);
    expect(screen.getByLabelText("Terminal two")).toBe(two);
    fireEvent.click(screen.getByRole("tab", { name: /^Terminals/ }));
    expect(screen.getByRole("tablist", { name: "Terminal sessions" })).toBe(list);
    expect(two.getAttribute("data-active")).toBe("true");
    await act(async () => {});
  } finally {
    window.removeEventListener("kview-terminal-close-request", closeRequest);
  }
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

it("serializes discovery and ignores a late inventory after terminal and port deletion", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  vi.stubGlobal("WebSocket", class {
    static OPEN = 1;
    readyState = 1;
    send() {}
    close() {}
  });
  const snapshot = { items: [
    { id: "pod-session", type: "terminal", title: "Pod shell", status: "running" },
    { id: "forward", type: "portforward", title: "Port", status: "running" },
    { id: "other", type: "terminal", title: "Other shell", status: "running" },
  ] };
  const stale = deferred<typeof snapshot>();
  const fresh = deferred<typeof snapshot>();
  const requests = vi.fn().mockResolvedValueOnce(snapshot)
    .mockReturnValueOnce(stale.promise).mockReturnValueOnce(fresh.promise).mockResolvedValue({ items: [] });
  vi.mocked(apiGet).mockImplementation(async path => path === "/api/sessions" ? requests() : { items: [] });
  const deletion = deferred<void>();
  vi.mocked(apiDelete).mockReturnValueOnce(deletion.promise).mockRejectedValueOnce({ status: 404 });
  await act(async () => { render(<UserSettingsProvider><ActivityPanel token="fixture" /></UserSettingsProvider>); });
  await act(async () => { fireEvent.click(screen.getByRole("tab", { name: /^Terminals/ })); });
  await screen.findByRole("textbox");
  const other = screen.getByLabelText("Terminal other");
  expect(requests).toHaveBeenCalledTimes(1);
  await act(async () => { vi.advanceTimersByTime(15000); });
  expect(requests).toHaveBeenCalledTimes(2);
  const pod = screen.getByRole("tab", { name: /Pod shell/ });
  fireEvent.click(within(pod).getByRole("button", { name: "Close terminal" }));
  expect(apiDelete).toHaveBeenCalledWith("/api/sessions/pod-session", "fixture");
  await act(async () => { deletion.resolve(); });
  await act(async () => { emitFocusPortForwardsTab(); });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Stop port forward" })); });
  expect(apiDelete).toHaveBeenCalledWith("/api/sessions/forward", "fixture");
  expect(requests).toHaveBeenCalledTimes(2);
  await act(async () => { stale.resolve(snapshot); });
  expect(requests).toHaveBeenCalledTimes(3);
  expect(screen.queryByText("forward")).toBeNull();
  expect(screen.queryByText(/Pod shell/)).toBeNull();
  expect(screen.getByLabelText("Terminal other")).toBe(other);
  await act(async () => { fresh.resolve({ items: [] }); });
  fireEvent.click(screen.getByRole("button", { name: "Collapse activity panel" }));
  await act(async () => { vi.advanceTimersByTime(5000); });
  expect(requests).toHaveBeenCalledTimes(4);
  expect(screen.getByLabelText("Terminal other")).toBe(other);
});

it("pauses collapsed local-only polling but discovers Pods on return and refreshes on port focus", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const inventory = vi.fn().mockResolvedValueOnce({ items: [] }).mockResolvedValue({ items: [
    { id: "discovered", type: "terminal", title: "Discovered", status: "running" },
  ] });
  vi.mocked(apiGet).mockImplementation(async path => path === "/api/sessions" ? inventory() : { items: [] });
  await act(async () => { render(<UserSettingsProvider><LocalTerminalProvider>
    <LocalTerminalMenu context="east" namespace="blue" onReveal={() => {}} />
    <ActivityPanel token="fixture" />
  </LocalTerminalProvider></UserSettingsProvider>); });
  fireEvent.click(screen.getByRole("button", { name: "Local terminals" }));
  await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name: "New Terminal" })); });
  await screen.findByRole("textbox", { name: "Local command" });
  fireEvent.click(screen.getByRole("button", { name: "Collapse activity panel" }));
  await act(async () => { vi.advanceTimersByTime(15000); });
  expect(inventory).toHaveBeenCalledTimes(1);
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Expand activity panel" })); });
  expect(screen.getByLabelText("Terminal discovered")).toBeTruthy();
  await act(async () => { emitFocusPortForwardsTab(); });
  await act(async () => { emitFocusPortForwardsTab(); });
  expect(inventory).toHaveBeenCalledTimes(4);
});
