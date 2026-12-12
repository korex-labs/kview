// @vitest-environment jsdom
import React, { Profiler } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import LocalTerminalView from "./LocalTerminalView";
import { runLocalCommand } from "./runLocalCommand";

vi.mock("./runLocalCommand", () => ({ runLocalCommand: vi.fn() }));
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

it("edits the real xterm buffer and appends hidden watch output without React commits or replay", async () => {
  // jsdom has no layout. Skip only the DOM renderer and fitting; exercise the
  // installed xterm input events, parser, cursor positioning and scrollback.
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(2026, 0, 1, 3, 4, 5));
  const open = vi.spyOn(Terminal.prototype, "open").mockImplementation(() => {});
  vi.spyOn(Terminal.prototype, "focus").mockImplementation(() => {});
  vi.spyOn(FitAddon.prototype, "fit").mockImplementation(() => {});
  let append!: (text: string) => void;
  vi.mocked(runLocalCommand).mockImplementation((_session, _token, _line, _signal, write) => {
    append = write;
    return new Promise(() => {});
  });
  const session = { id: "local:1", context: "east", namespace: "blue", number: 1 };
  const commit = vi.fn();
  const shell = (active: boolean) => <Profiler id="local" onRender={commit}>
    <LocalTerminalView session={session} token="fixture" active={active} focusNonce={0} />
  </Profiler>;
  const view = render(shell(true));
  const term = open.mock.instances[0] as unknown as Terminal;
  const flush = () => new Promise<void>(resolve => term.write("", resolve));
  term.input("k get 🐈s"); term.input("\x1b[D"); term.input("\x7f"); term.input("pod");
  await flush();
  expect(term.buffer.active.getLine(0)?.translateToString(true)).toBe("[03:04:05] east/blue $: k get pods");
  act(() => term.input("\r"));
  expect(vi.mocked(runLocalCommand).mock.calls[0][2]).toBe("k get pods");
  view.rerender(shell(false));
  commit.mockClear();
  const input = vi.fn();
  term.onData(input);
  append("first\r\n\x1b"); append("[6n\x9b2J\nlast");
  await flush();
  expect(input).not.toHaveBeenCalled(); // no device-status reply
  expect(commit).not.toHaveBeenCalled();
  view.rerender(shell(true));
  await flush();
  expect(open).toHaveBeenCalledTimes(1);
  const rows = Array.from({ length: 4 }, (_, i) => term.buffer.active.getLine(i)?.translateToString(true));
  expect(rows).toEqual(["[03:04:05] east/blue $: k get pods", "first", "[6n2J", "last"]);
  expect(term.options.scrollback).toBe(2000);
});
