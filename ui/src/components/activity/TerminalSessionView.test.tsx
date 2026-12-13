// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import TerminalSessionView from "./TerminalSessionView";

const terminal = vi.hoisted(() => ({ created: vi.fn(), disposed: vi.fn(), focused: vi.fn(), fit: vi.fn(), write: vi.fn(), input: vi.fn(), resize: vi.fn() }));
const requestFocus = vi.hoisted(() => vi.fn());
vi.mock("../../keyboard/KeyboardProvider", () => ({ useKeyboardControls: () => ({ requestKeyboardFocus: requestFocus }) }));
vi.mock("@xterm/xterm", () => ({ Terminal: class {
  cols = 80;
  rows = 24;
  constructor() { terminal.created(); }
  loadAddon() {}
  open(node: HTMLElement) { const input = document.createElement("textarea"); input.className = "xterm-helper-textarea"; node.appendChild(input); }
  focus() { terminal.focused(); }
  onData(callback: (data: string) => void) { terminal.input(callback); return { dispose: vi.fn() }; }
  onResize(callback: () => void) { terminal.resize(callback); return { dispose: vi.fn() }; }
  dispose() { terminal.disposed(); }
  write = terminal.write;
  writeln = terminal.write;
} }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() { terminal.fit(); } } }));

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.clearAllMocks(); });

it("does not reconnect or steal focus while hidden, including delayed mount focus", () => {
  const connected = vi.fn();
  const closed = vi.fn();
  vi.stubGlobal("WebSocket", class {
    static OPEN = 1;
    readyState = 1;
    constructor() { connected(); }
    close() { closed(); }
    send() {}
  });
  const frames: FrameRequestCallback[] = [];
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => { frames.push(callback); return frames.length; });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
  const view = render(<TerminalSessionView id="session" token="token" active={false} />);
  act(() => { frames.forEach((callback) => callback(0)); });
  expect(requestFocus).not.toHaveBeenCalled();
  view.rerender(<TerminalSessionView id="session" token="token" active focusNonce={1} />);
  expect(requestFocus).toHaveBeenCalledTimes(1);
  const focus = requestFocus.mock.calls[0][0].focus as () => boolean;
  act(() => { expect(focus()).toBe(true); });
  expect(terminal.focused).toHaveBeenCalledTimes(1);
  view.rerender(<TerminalSessionView id="session" token="token" active={false} />);
  expect(focus()).toBe(false);
  expect(terminal.focused).toHaveBeenCalledTimes(1);
  view.rerender(<TerminalSessionView id="session" token="token" active focusNonce={2} />);
  expect(requestFocus).toHaveBeenCalledTimes(2);
  expect(connected).toHaveBeenCalledTimes(1);
  expect(terminal.created).toHaveBeenCalledTimes(1);
  expect(terminal.disposed).not.toHaveBeenCalled();
  view.unmount();
  expect(terminal.disposed).toHaveBeenCalledTimes(1);
  expect(closed).toHaveBeenCalledTimes(1);
});

it("closes connecting sockets and ignores queued callbacks and Blob reads after replacement or unmount", async () => {
  const sockets: Socket[] = [];
  class Socket {
    static CONNECTING = 0;
    static OPEN = 1;
    readyState = 0;
    close = vi.fn();
    send = vi.fn();
    onmessage!: (event: { data: Blob | string }) => void;
    onopen!: () => void;
    onerror!: () => void;
    onclose!: () => void;
    constructor() { sockets.push(this); }
  }
  vi.stubGlobal("WebSocket", Socket);
  const frames: FrameRequestCallback[] = [];
  vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => frames.push(callback));
  const view = render(<TerminalSessionView id="session" token="first" />);
  const first = sockets[0];
  view.rerender(<TerminalSessionView id="session" token="second" />);
  expect(first.close).toHaveBeenCalledTimes(1);
  const second = sockets[1];
  second.readyState = Socket.OPEN;
  const { onmessage, onopen, onerror, onclose } = second;
  const focus = requestFocus.mock.calls[1][0].focus;
  let resolve!: (value: string) => void;
  const text = new Promise<string>(done => { resolve = done; });
  const blob = Object.assign(new Blob(), { text: () => text });
  onmessage({ data: blob });
  view.rerender(<TerminalSessionView id="session" token="third" />);
  expect(second.close).toHaveBeenCalledTimes(1);
  sockets[2].readyState = Socket.OPEN;
  onopen();
  onerror();
  onclose();
  onmessage({ data: "late" });
  terminal.input.mock.calls[1][0]("late input");
  terminal.resize.mock.calls[1][0]();
  frames[1](0);
  expect(focus()).toBe(false);
  expect(requestFocus).toHaveBeenCalledTimes(3);
  expect(second.send).not.toHaveBeenCalled();
  expect(sockets[2].send).not.toHaveBeenCalled();
  sockets[2].onmessage({ data: "current" });
  sockets[2].onmessage({ data: blob });
  view.unmount();
  resolve("late Blob");
  await text;
  expect(terminal.write.mock.calls).toEqual([["current"]]);
});

it("cancels the delayed debug close when credentials change", () => {
  vi.useFakeTimers();
  const send = vi.fn();
  vi.stubGlobal("WebSocket", class {
    static OPEN = 1;
    readyState = 1;
    send = send;
    close() {}
  });
  const onClose = vi.fn();
  const session = { id: "debug", title: "Debug", status: "running", metadata: { terminalKind: "pod-debug" } };
  const view = render(<TerminalSessionView id="debug" session={session} token="old" onClose={onClose} />);
  window.dispatchEvent(new CustomEvent("kview-terminal-close-request", { detail: { id: "debug" } }));
  expect(send).toHaveBeenCalledTimes(1);
  view.rerender(<TerminalSessionView id="debug" session={session} token="new" onClose={onClose} />);
  act(() => { vi.advanceTimersByTime(200); });
  expect(onClose).not.toHaveBeenCalled();
});
