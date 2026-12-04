// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { apiGetWithContext } from "../../../api";
import CronJobsTable from "./CronJobsTable";

vi.mock("../../../api", async original => ({ ...await original<object>(), apiGetWithContext: vi.fn() }));
vi.mock("../../../activeContext", () => ({ useActiveContext: () => "fixture" }));
vi.mock("../../../connectionState", () => ({ useConnectionState: () => ({ health: "healthy" }) }));
// No stream events: the mounted list has to discover dependency changes itself.
vi.mock("../../../utils/useResourceLive", () => ({ default: () => ({ state: "live" }) }));
vi.mock("../../../utils/useEmptyListAccessCheck", () => ({ default: () => null }));
vi.mock("../../../keyboard/KeyboardProvider", () => ({ useKeyboardControls: () => ({ keyboardSettings: {}, requestKeyboardFocus: vi.fn() }), useTableKeyboardControls: vi.fn() }));
vi.mock("../../../settingsContext", async () => {
  const { defaultUserSettings } = await import("../../../settings");
  const settings = defaultUserSettings(); settings.resourceTags.enabled = false;
  return { useUserSettings: () => ({ settings, setSettings: vi.fn() }) };
});
vi.mock("./CronJobDrawer", () => ({ default: () => null }));
afterEach(() => { cleanup(); vi.useRealTimers(); vi.resetAllMocks(); });

it("repaints the actual Live table from the namespace cache when only evidence changes", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  const list = "/api/namespaces/sample/cronjobs";
  const probe = "/api/dataplane/revision?kind=cronjobs&namespace=sample";
  const row = { namespace: "sample", name: "timer", uid: "parent", active: 1, suspend: false };
  const block = { jobName: "run", jobUID: "child", jobStartedAt: 100, missedScheduleAt: 200 };
  let marker = "1/1/1";
  vi.mocked(apiGetWithContext).mockImplementation(async (path, token, context) => {
    expect([token, context]).toEqual(["token", "fixture"]);
    if (path === probe) return { projectionRevision: marker };
    if (path !== list && path !== `${list}?refresh=revision`) throw Error(`unexpected request: ${path}`);
    return { items: [{ ...row, scheduleBlock: marker === "1/1/1" ? block : undefined }], meta: { revision: "1" } };
  });
  await act(async () => { render(<CronJobsTable token="token" namespace="sample" />); });
  expect(screen.getByText("Schedule overdue")).toBeTruthy();
  await act(async () => { fireEvent.click(screen.getByLabelText(/^Live=/)); });
  const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  await tick();
  await tick(); // unchanged header: no reread
  marker = "1/2/1";
  await tick();
  expect(screen.queryByText("Schedule overdue")).toBeNull();
  expect(screen.getByText("Active · 1 Job")).toBeTruthy();
  expect(vi.mocked(apiGetWithContext).mock.calls.map(([path]) => path)).toEqual([
    list, probe, `${list}?refresh=revision`, probe, probe, `${list}?refresh=revision`,
  ]);
});
