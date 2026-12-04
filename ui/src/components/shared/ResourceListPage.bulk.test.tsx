// @vitest-environment jsdom

import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ResourceListPage from "./ResourceListPage";
import type { BulkTarget } from "../mutations/BulkActionsDialog";

const connection = vi.hoisted(() => ({ health: "healthy", context: "kind-test" }));
vi.mock("../../activeContext", () => ({ useActiveContext: () => connection.context }));
vi.mock("../../connectionState", () => ({ useConnectionState: () => connection }));
vi.mock("../../keyboard/KeyboardProvider", () => ({
  useKeyboardControls: () => ({ keyboardSettings: {}, requestKeyboardFocus: (request: { focus: () => boolean }) => request.focus() }),
  useTableKeyboardControls: vi.fn(),
}));
vi.mock("../../settingsContext", async () => {
  const { defaultUserSettings } = await import("../../settings");
  const settings = defaultUserSettings();
  settings.resourceTags.enabled = false;
  return { useUserSettings: () => ({ settings, setSettings: vi.fn() }) };
});
vi.mock("../../utils/useEmptyListAccessCheck", () => ({ default: () => null }));

afterEach(() => {
  cleanup();
  connection.context = "kind-test";
  connection.health = "healthy";
  window.localStorage.clear();
  vi.restoreAllMocks();
});

// Exercise the real grid/toolbar; the dialog owns execution and its own tests.
vi.mock("../mutations/BulkActionsDialog", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../mutations/BulkActionsDialog")>();
  return { ...actual, default: (props: React.ComponentProps<typeof actual.default>) => props.resource !== "jobs" ? <actual.default {...props} /> :
    <div role="dialog"><output aria-label="Review payload">{JSON.stringify({ context: props.context, targets: props.targets })}</output><button onClick={props.onClose}>Close review</button><button onClick={() => { props.onStart?.(); props.onComplete(); }}>Complete</button></div> };
});

type Row = BulkTarget & { id: string; active: number };
const target = ({ name, namespace, uid }: Row) => ({ name, namespace, uid });
const columns = [{ field: "name", width: 200 }];
const row = (name: string, uid: string): Row => ({ id: name, name, uid, namespace: "work", active: 1 });
const fixture = [row("a", "one"), row("b", "two"), row("c", "")];
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
function mount(fetchRows = vi.fn().mockResolvedValue({ rows: fixture })) {
  const page = (props: Partial<React.ComponentProps<typeof ResourceListPage<Row>>> = {}) => <ResourceListPage<Row>
    token="token" namespace="work" resourceKey="jobs" columns={columns} fetchRows={fetchRows} getBulkTarget={target}
    suspendPolling filterLabel="Filter jobs" renderDrawer={({open}) => open && <div>Row details</div>} {...props} />;
  const view = render(page());
  return { update: (props: Parameters<typeof page>[0]) => view.rerender(page(props)), fetchRows };
}

describe("bulk selection", () => {
  it("keeps drawer navigation separate and reviews only explicit UID-backed rows, including active Jobs", async () => {
    const { fetchRows } = mount();
    await screen.findByText("a");
    expect(screen.queryByRole("checkbox")).toBeNull();
    click("Select");
    expect((screen.getByLabelText("Select c") as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Actions" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.doubleClick(screen.getByText("a"));
    expect(screen.queryByText("Row details")).toBeNull();
    fireEvent.click(screen.getByLabelText("Select eligible rows on this page"));
    expect(screen.getByText("2 / 50 selected")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Select b"));
    click("Actions");
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", {name: "Delete"}));
    expect(JSON.parse(screen.getByLabelText("Review payload").textContent!)).toEqual({ context: "kind-test", targets: [target(fixture[0])] });
    click("Complete");
    await waitFor(() => expect(fetchRows).toHaveBeenCalledTimes(2));
    click("Close review");
    fireEvent.doubleClick(screen.getByText("a"));
    expect(screen.getByText("Row details")).toBeTruthy();
  });

  it("opens the chosen CronJob confirmation and preserves selection on cancel", async () => {
    const { update } = mount();
    update({ resourceKey: "cronjobs" });
    await screen.findByText("a");
    click("Select");
    fireEvent.click(screen.getByLabelText("Select a"));
    click("Actions");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getAllByRole("menuitem").map(item => item.textContent)).toEqual(["Suspend schedules", "Resume schedules", "Delete"]);
    expect(screen.getAllByRole("menuitem").map(item => item.querySelector("svg")?.getAttribute("data-testid"))).toEqual(["PauseCircleOutlinedIcon", "PlayArrowIcon", "DeleteOutlineOutlinedIcon"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Resume schedules" }));
    expect(screen.getByRole("button", { name: /^Resume schedules ·/ })).toBeTruthy();
    click("Cancel");
    expect(screen.getByText("1 / 50 selected")).toBeTruthy();
  });

  it("never silently truncates a page at the limit or selects rows on other pages", async () => {
    const rows = Array.from({ length: 101 }, (_, i) => row(`job-${String(i).padStart(3, "0")}`, `uid-${i}`));
    mount(vi.fn().mockResolvedValue({ rows }));
    await screen.findByText("job-000");
    click("Select");
    const selectPage = () => screen.getByLabelText("Select eligible rows on this page") as HTMLInputElement;
    expect(selectPage().disabled).toBe(true);
    expect(screen.getByText("0 / 50 selected")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Go to next page"));
    fireEvent.click(selectPage());
    expect(screen.getByText("1 / 50 selected")).toBeTruthy();
    click("Actions");
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", {name: "Delete"}));
    expect(JSON.parse(screen.getByLabelText("Review payload").textContent!).targets).toEqual([target(rows[100])]);
  });

  it.each(["token", "context", "namespace", "resource", "filter", "replacement", "disappearance"])('invalidates an open review on %s change', async change => {
    const { update, fetchRows } = mount();
    await screen.findByText("a");
    click("Select");
    fireEvent.click(screen.getByLabelText("Select a"));
    click("Actions");
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", {name: "Delete"}));
    expect(screen.getByRole("dialog")).toBeTruthy();
    if (change === "context") { connection.context = "other"; update({}); }
    if (change === "token") update({ token: "other" });
    if (change === "namespace") update({ namespace: "other" });
    if (change === "resource") update({ resourceKey: "services" });
    if (change === "filter") update({ filterIntent: { value: "a", nonce: 1 } });
    if (change === "replacement" || change === "disappearance") {
      fetchRows.mockResolvedValue({ rows: change === "replacement" ? [row("a", "new")] : [] });
      update({ externalRevision: "2" });
    }
    await waitFor(() => expect(screen.queryAllByRole("checkbox")).toHaveLength(0));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
