// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { UserSettingsProvider } from "../../../settingsContext";
import NodeDrawer from "./NodeDrawer";

const get = vi.fn();
let offline = false;
vi.mock("../../../api", async importOriginal => ({ ...await importOriginal<typeof import("../../../api")>(), apiGetWithContext: (...args: unknown[]) => get(...args) }));
vi.mock("../../../connectionState", async importOriginal => ({ ...await importOriginal<typeof import("../../../connectionState")>(), useConnectionState: () => ({ health: offline ? "unhealthy" : "healthy", retryNonce: 0 }) }));
vi.mock("../../metrics/useMetricsStatus", () => ({ useMetricsStatus: () => null, isMetricsUsable: () => false }));
vi.mock("../../../utils/useResourceSignals", () => ({ default: () => ({ signals: [] }) }));
afterEach(() => { cleanup(); offline = false; get.mockReset(); });

function drawer(uid: string) {
  return <UserSettingsProvider><NodeDrawer open nodeName="worker-a" expectedUID={uid} token="test-token" onClose={() => {}} /></UserSettingsProvider>;
}
function response(uid: string) {
  return { item: { summary: { name: "worker-a", uid }, derived: { source: "cache", note: `Details for ${uid}` } } };
}
it("withholds the replacement Node and shell actions when UID verification fails", async () => {
  get.mockResolvedValue(response("replacement"));
  render(drawer("historical"));
  await screen.findByText(/Node may have been replaced/);
  expect(screen.queryByText("Details for replacement")).toBeNull();
  expect(screen.queryByRole("tab")).toBeNull();
});
it("does not reuse previously verified details when the expected UID changes offline", async () => {
  get.mockResolvedValue(response("previous"));
  const view = render(drawer("previous"));
  await screen.findByText("Details for previous");
  offline = true;
  view.rerender(drawer("historical"));
  expect(screen.queryByText("Details for previous")).toBeNull();
  expect(screen.queryByRole("tab")).toBeNull();
  expect(screen.getByText(/identity has not been verified/)).toBeTruthy();
});
