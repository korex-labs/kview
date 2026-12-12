// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { UserSettingsProvider } from "../../settingsContext";
import ActivityTabs from "./ActivityTabs";
import { LocalTerminalProvider, useLocalTerminals } from "./localTerminals";

vi.mock("../../connectionState", () => ({ useConnectionState: () => ({ health: "unhealthy" }) }));
vi.mock("./LocalTerminalView", () => ({ default: () => null }));
afterEach(cleanup);

const context = "long-context-name-that-overflows-the-terminal-tab";
const label = `Local 2 · ${context} / team-two`;
function Harness() {
  const { create } = useLocalTerminals();
  return <><button onClick={() => { create(context, "team-one"); create(context, "team-two"); }}>Open</button>
    <ActivityTabs panelOpen tab={2} token="fixture" /></>;
}

it("shows the full local label on hover and keyboard focus without changing tab or close semantics", async () => {
  render(<UserSettingsProvider><LocalTerminalProvider><Harness /></LocalTerminalProvider></UserSettingsProvider>);
  fireEvent.click(screen.getByText("Open"));
  const tab = screen.getByRole("tab", { name: `${label} Close terminal` });
  fireEvent.mouseOver(tab);
  expect((await screen.findByRole("tooltip")).textContent).toBe(label);
  expect(tab.getAttribute("aria-selected")).toBe("false");
  fireEvent.mouseLeave(tab);
  await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
  fireEvent.keyDown(document, { key: "Tab" });
  act(() => tab.focus());
  expect((await screen.findByRole("tooltip")).textContent).toBe(label);
  fireEvent.click(tab);
  expect(screen.getByRole("tab", { name: `${label} Close terminal` }).getAttribute("aria-selected")).toBe("true");
  fireEvent.click(within(tab).getByRole("button", { name: "Close terminal" }));
  expect(screen.queryByRole("tab", { name: /^Local 2/ })).toBeNull();
  expect(screen.getByRole("tab", { name: /^Local 1/ }).getAttribute("aria-selected")).toBe("true");
});
