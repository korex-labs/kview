// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import LocalTerminalView from "./LocalTerminalView";
import { runLocalCommand } from "./runLocalCommand";
import * as completion from "./completeLocalCommand";

vi.mock("./runLocalCommand", () => ({ runLocalCommand: vi.fn() }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); vi.restoreAllMocks(); });
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(2026, 0, 1, 3, 4, 5));
  vi.mocked(runLocalCommand).mockReset();
  // Skip jsdom layout, not xterm's keyboard events, bracketed paste or parser.
  vi.spyOn(Terminal.prototype, "open").mockImplementation(function (this: Terminal) {
    (this as unknown as { _core: { textarea: HTMLTextAreaElement } })._core.textarea = document.createElement("textarea");
  });
  vi.spyOn(Terminal.prototype, "focus").mockImplementation(() => {});
  vi.spyOn(FitAddon.prototype, "fit").mockImplementation(() => {});
});

function mount(number = 1) {
  const session = { id: `local:${number}`, context: "east", namespace: "blue", number };
  const view = render(<LocalTerminalView session={session} token="fixture" active focusNonce={0} />);
  const instances = vi.mocked(Terminal.prototype.open).mock.instances;
  const term = instances[instances.length - 1] as Terminal;
  const flush = () => new Promise<void>(resolve => term.write("", resolve));
  const current = () => term.buffer.active.getLine(term.buffer.active.baseY + term.buffer.active.cursorY)!;
  const row = () => current().translateToString(true);
  const submit = async (text: string) => { await act(async () => { term.input(text); term.input("\r"); }); await flush(); };
  return { view, term, flush, row, current, submit, session };
}

it("bounds history per session and restores the draft and insertion point after recall", async () => {
  vi.mocked(runLocalCommand).mockResolvedValue(0);
  const a = mount();
  await act(async () => {
    for (let i = 0; i <= 100; i++) { a.term.input(`k get pod/${i}`); a.term.input("\r"); await Promise.resolve(); }
  });
  a.term.input("🐈s"); a.term.input("\x1b[D");
  for (let i = 0; i < 105; i++) a.term.input("\x1b[A");
  await a.flush(); expect(a.row()).toMatch(/k get pod\/1$/);
  for (let i = 0; i < 105; i++) a.term.input("\x1b[B");
  a.term.input("cat"); await a.flush(); expect(a.row()).toMatch(/🐈cats$/);
  const b = mount(2); b.term.input("\x1b[A"); await b.flush(); expect(b.row()).toBe("[03:04:05] east/blue $: ");
});

it("keeps narrow input on one row and restores the frozen full prompt when widened", async () => {
  const { term, row, flush } = mount();
  await flush(); term.resize(12, 24); await flush();
  const rowAfterResize = term.buffer.active.cursorY;
  term.input("abc"); await flush();
  expect(row()).toBe("$: abc"); expect(term.buffer.active.cursorY).toBe(rowAfterResize);
  vi.setSystemTime(new Date(2026, 0, 1, 13, 14, 15)); term.resize(80, 24); await flush();
  expect(row()).toBe("[03:04:05] east/blue $: abc");
});

it("treats real bracketed pastes, including a lone newline or tab, as edits", async () => {
  const complete = vi.spyOn(completion, "completeLocalCommand");
  vi.mocked(runLocalCommand).mockResolvedValue(0);
  const { term, flush, submit } = mount(); await flush();
  term.paste("k get"); term.paste("\n"); term.paste("pods\r\n-A"); term.paste("\t"); term.paste("\x1b[2J\x03");
  expect(runLocalCommand).not.toHaveBeenCalled(); expect(complete).not.toHaveBeenCalled();
  await submit(""); expect(vi.mocked(runLocalCommand).mock.calls[0][2]).toBe("k get pods -A [2J");
});

it("applies a unique catalog completion without submitting it", async () => {
  const { term, flush, row } = mount(); term.input("kubec"); term.input("\t"); await flush();
  expect(row()).toBe("[03:04:05] east/blue $: kubectl "); expect(runLocalCommand).not.toHaveBeenCalled();
});

it("passes UTF-16 offsets to Tab and inserts at the returned cursor after listing choices", async () => {
  const complete = vi.spyOn(completion, "completeLocalCommand").mockReturnValue({ line: "🐈pods!", cursor: 6, options: ["pods", "podsets"] });
  const { term, flush, row } = mount(); term.input("🐈po!"); term.input("\x1b[D"); term.input("\t"); term.input("?");
  await flush(); expect(complete).toHaveBeenCalledWith("🐈po!", 4);
  expect(term.buffer.active.getLine(1)?.translateToString(true)).toBe("pods  podsets");
  expect(row()).toBe("[03:04:05] east/blue $: 🐈pods?!"); expect(runLocalCommand).not.toHaveBeenCalled();
});

it("fetches only for a resource slot and ignores a pending Tab after cursor or draft changes", async () => {
  let release!: (v: Response) => void;
  const fetcher = vi.fn(() => new Promise<Response>(resolve => { release = resolve; }));
  vi.stubGlobal("fetch", fetcher);
  const { term, flush, row } = mount();
  term.resize(160, 24);
  term.input("k get -n te"); term.input("\t"); term.input("am widgets.example");
  expect(fetcher).not.toHaveBeenCalled();
  term.input("\t"); term.input("\t"); term.input("\x1b[D"); term.input("\x1b[C");
  term.input("x"); term.input("\x7f");
  expect(fetcher).toHaveBeenCalledExactlyOnceWith("/api/console/resources", expect.objectContaining({
    headers: { Authorization: "Bearer fixture", "X-Kview-Context": "east" },
  }));
  release(Response.json({ resources: ["widgets.example.io"] })); await flush();
  expect(row()).not.toContain("example.io");
  term.input("\t"); await Promise.resolve(); await flush();
  expect(row()).toMatch(/widgets\.example\.io $/);
  term.input("demo"); term.input("\t"); await flush();
  expect(fetcher).toHaveBeenCalledTimes(1); expect(runLocalCommand).not.toHaveBeenCalled();
});

it("discards old-context results across session replacement and caps displayed catalog matches", async () => {
  let old!: (v: Response) => void;
  const fetcher = vi.fn().mockImplementationOnce(() => new Promise<Response>(resolve => { old = resolve; }))
    .mockResolvedValueOnce(Response.json({ resources: Array.from({ length: 60 }, (_, i) => `type${String(i).padStart(2, "0")}.west.io`) }));
  vi.stubGlobal("fetch", fetcher);
  const a = mount(); a.term.input("k get "); a.term.input("\t");
  a.view.rerender(<LocalTerminalView session={{ ...a.session, id: "local:2", context: "west" }} token="fixture" active focusNonce={1} />);
  expect(fetcher.mock.calls[0][1].signal.aborted).toBe(true);
  const instances = vi.mocked(Terminal.prototype.open).mock.instances;
  const b = instances[instances.length - 1] as Terminal;
  b.input("k get "); b.input("\t"); old(Response.json({ resources: ["east-only"] }));
  await new Promise<void>(resolve => setTimeout(resolve, 0));
  await new Promise<void>(resolve => b.write("", resolve));
  const buffer = Array.from({ length: b.buffer.active.length }, (_, i) => b.buffer.active.getLine(i)?.translateToString(true)).join("");
  expect(buffer).toContain("type23.west.io"); expect(buffer).not.toContain("type24.west.io");
  expect(buffer).toContain("(+36 more)"); expect(buffer).not.toContain("east-only");
  expect(fetcher.mock.calls[1][1].headers["X-Kview-Context"]).toBe("west");
});

it("freezes local completion time and retains accessible results without exit-marker rows", async () => {
  vi.mocked(runLocalCommand).mockResolvedValueOnce(0).mockResolvedValueOnce(7).mockImplementation(() => new Promise(() => {}));
  const { term, view, submit, row, current, flush } = mount();
  await flush();
  const prefix = "[03:04:05] east/blue $: ";
  function expectPrompt(expected: string, dollarColor?: number) {
    expect(row()).toBe(expected);
    // Verify parsed prompt cells; separators and typed input stay neutral.
    for (let i = 0; i < expected.length; i++) {
      const cell = current().getCell(i)!;
      const slot = i < 10 ? 2 : i >= 11 && i < 15 ? 4 : i >= 16 && i < 20 ? 3 : expected[i] === "$" ? dollarColor : undefined;
      if (slot !== undefined) expect(cell.getFgColor()).toBe(slot);
      else expect(cell.isFgDefault()).toBeTruthy();
    }
  }
  expectPrompt(prefix);
  await submit("help"); expect(view.getByRole("status").textContent).toBe("Exited 0");
  expectPrompt(prefix, 2); expect(term.buffer.active.cursorY).toBe(1);
  vi.setSystemTime(new Date(2026, 0, 1, 13, 14, 15)); term.resize(90, 24); term.input("x"); await flush();
  expectPrompt(prefix + "x", 2);
  await submit(""); expect(view.getByRole("status").textContent).toBe("Exited 7"); expectPrompt("[13:14:15] east/blue $: ", 1);
  await submit("k get pods -w"); act(() => term.input("\x03")); await flush();
  expect(view.getByRole("status").textContent).toBe("Interrupted"); expectPrompt("[13:14:15] east/blue $: ", 3);
  expect(vi.mocked(runLocalCommand).mock.calls[2][3].aborted).toBe(true);
});

it.each([ ["kubectl get pods", true], ["k get pods -A", true], ["k get pods -o json", false], ["k get pods --output=yaml", false], ["k get pods -w", false], ["k get pods --no-headers", false] ] as const)("styles only the default table header for %s", async (cmd, bold) => {
  vi.mocked(runLocalCommand).mockImplementation(async (_s, _t, _cmd, _signal, append) => {
    append("NA"); append("ME    READY\r"); append("\nfirst   1/1\nNA"); append("ME    READY\nlast"); return 0;
  });
  const { term, submit } = mount(); await submit(cmd);
  const lines = Array.from({ length: 4 }, (_, i) => term.buffer.active.getLine(i + 1)!);
  expect(lines.map(l => l.translateToString(true))).toEqual(["NAME    READY", "first   1/1", "NAME    READY", "last"]);
  expect(lines.map(l => Boolean(l.getCell(0)?.isBold()))).toEqual([bold, false, false, false]);
});
