// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import DataplaneSearchDrawer from "../../search/DataplaneSearchDrawer";
import { apiGet, apiGetWithContext, setApiDefaultContext } from "../../../api";
import { ActiveContextProvider } from "../../../activeContext";
import { UserSettingsProvider } from "../../../settingsContext";
import KeyboardProvider from "../../../keyboard/KeyboardProvider";
import { defaultKeyboardSettings } from "../../../settings";
import PodDrawer from "./PodDrawer";

vi.mock("../../../api", async (original) => ({ ...await original<typeof import("../../../api")>(), apiGet: vi.fn(), apiGetWithContext: vi.fn() }));
vi.mock("../../../utils/useResourceSignals", () => ({ default: () => [] }));
vi.mock("../../metrics/useMetricsStatus", () => ({ useMetricsStatus: () => null, isMetricsUsable: () => false }));
vi.mock("../../shared/ResourceTags", () => ({ ResourceDrawerTags: () => null }));
vi.mock("../../shared/ResourceMacros", () => ({ ResourceDrawerMacros: () => null }));
vi.mock("../../shared/ResourceDynamicLinks", () => ({ default: () => null }));
vi.mock("../persistentvolumeclaims/PVCActions", () => ({ default: () => null }));
vi.mock("../../shared/ResourceMapPanel", () => ({ default: () => <div>Map content</div> }));
vi.mock("../../shared/CodeBlock", () => ({ default: ({ code }: { code: string }) => <pre>{code}</pre> }));
vi.mock("../../shared/YamlEditDialog", () => ({ default: () => null }));
vi.mock("../../mutations/useResourceCapabilities", () => ({ useResourceCapabilities: () => ({ patch: false }), RBAC_DISABLED_REASON: "Denied" }));
vi.mock("../../mutations/useMutationDialog", () => ({ useMutationDialog: () => ({ open: vi.fn() }) }));
vi.mock("./PodActions", () => ({ default: () => null }));


const details = {
  summary: { uid: "pod-uid", name: "api", namespace: "prod", phase: "Running", ready: "1/1", restarts: 0, maxRestarts: 0 },
  conditions: [], lifecycle: {}, containers: [], resources: { podSecurityContext: {} },
  metadata: { labels: { app: "navigation-fixture" }, annotations: {} },
  yaml: "apiVersion: v1\nkind: Pod\nmetadata:\n  name: api\n",
};

function Harness({ search = false, token = "test" }: { search?: boolean; token?: string }) {
  return <ActiveContextProvider value="test"><UserSettingsProvider><KeyboardProvider
    settingsOpen={false} keyboardSettings={defaultKeyboardSettings()}
    onFocusGlobalSearch={vi.fn()} onSelectSection={vi.fn()} onOpenSettings={vi.fn()}
  >{search ? <DataplaneSearchDrawer token="test" item={{ cluster: "west", kind: "pods", namespace: "prod", name: "api" }} onClose={vi.fn()} />
      : <PodDrawer open token={token} namespace="prod" podName="api" onClose={vi.fn()} />}</KeyboardProvider></UserSettingsProvider></ActiveContextProvider>;
}

afterEach(() => { cleanup(); localStorage.clear(); vi.clearAllMocks(); vi.unstubAllGlobals(); setApiDefaultContext(""); });

it("retries failed Pod details in place using the drawer context", async () => {
  vi.mocked(apiGet).mockRejectedValueOnce(Object.assign(new Error("Service Unavailable"), { status: 503 }))
    .mockResolvedValueOnce({ active: "test", item: details });
  vi.mocked(apiGetWithContext).mockResolvedValue({ active: "test", items: [] });
  render(<Harness token="retry-test" />);
  expect(await screen.findByText(/HTTP 503.*Service Unavailable/)).toBeTruthy();
  expect(apiGet).toHaveBeenCalledTimes(1);
  setApiDefaultContext("other");
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await screen.findByRole("tab", { name: "Overview" });
  expect(screen.queryByText(/Service Unavailable/)).toBeNull();
  expect(apiGet).toHaveBeenCalledTimes(2);
  expect(apiGet).toHaveBeenLastCalledWith("/api/namespaces/prod/pods/api", "retry-test", expect.objectContaining({ headers: { "X-Kview-Context": "test" } }));
});

it("automatically matches loaded Pod labels on Overview without another Pod read", async () => {
  vi.mocked(apiGet).mockResolvedValue({ active: "test", item: details });
  vi.mocked(apiGetWithContext).mockResolvedValue({ active: "test", items: [{
    name: "navigation-budget", namespace: "prod", uid: "budget-uid", selector: { matchLabels: { app: "navigation-fixture" } },
    disruptionsAllowed: 0, generation: 1, observedGeneration: 1,
  }] });
  render(<Harness />);
  await screen.findByRole("button", { name: "navigation-budget" });
  expect(screen.queryByRole("button", { name: "Load budgets" })).toBeNull();
  expect(vi.mocked(apiGet).mock.calls.map(c => c[0])).toEqual(["/api/namespaces/prod/pods/api"]);
  expect(vi.mocked(apiGetWithContext).mock.calls.filter(([path]) => path.includes("poddisruptionbudgets")).map(c => c.slice(0, 3)))
    .toEqual([["/api/poddisruptionbudgets?namespace=prod", "test", "test"]]);
});

it("opens the declared PVC from Resources in the Pod namespace without fetching storage to discover it", async () => {
  const claimPath = "/api/namespaces/prod/persistentvolumeclaims/data-claim";
  vi.mocked(apiGet).mockImplementation(async path => {
    if (path === claimPath) return { active: "test", item: { summary: { name: "data-claim", namespace: "prod", phase: "Bound" } } };
    if (path.startsWith(`${claimPath}/events`)) return { items: [] };
    if (path !== "/api/namespaces/prod/pods/api") throw Error(`Unexpected path: ${path}`);
    return { active: "test", item: { ...details, resources: { volumes: [
      { name: "disk", type: "PVC", source: "data-claim" }, { name: "alias", type: "PVC", source: "data-claim" },
      { name: "config", type: "ConfigMap", source: "not-a-claim" },
    ] } } };
  });
  await act(async () => { render(<Harness />); });
  expect(screen.queryByText("Storage · Persistent volume claims")).toBeNull();
  expect(screen.queryByText("not-a-claim")).toBeNull();
  expect(vi.mocked(apiGet).mock.calls.map(c => c[0])).toEqual(["/api/namespaces/prod/pods/api"]);
  fireEvent.click(screen.getByRole("tab", { name: "Resources" }));
  fireEvent.click(screen.getAllByRole("button", { name: "data-claim" })[0]);
  const pvc = await screen.findByTestId("drawer-persistentvolumeclaims");
  expect(await within(pvc).findByText("No conditions reported for this PVC.")).toBeTruthy();
  expect(apiGet).toHaveBeenCalledWith(claimPath, "test", expect.objectContaining({ headers: { "X-Kview-Context": "test" } }));
  fireEvent.click(within(pvc).getByRole("button", { name: "Close drawer" }));
  const origin = within(screen.getByTestId("drawer-pods"));
  expect(origin.getByRole("tab", { name: "Resources" }).getAttribute("aria-selected")).toBe("true");
  expect(origin.getAllByRole("button", { name: "data-claim" })).toHaveLength(2);
  expect(origin.getByText("not-a-claim")).toBeTruthy();
});



it("opens only the named PriorityClass and returns to the Pod overview", async () => {
  vi.mocked(apiGet).mockResolvedValue({ item: { ...details, lifecycle: { priorityClass: "batch-priority" } } });
  vi.mocked(apiGetWithContext).mockImplementation(async path => path.startsWith("/api/priorityclasses/") ? { active: "test", item: { name: "batch-priority", uid: "class-a", value: 0, globalDefault: false, preemptionPolicy: "Never" } } : { items: [] });
  await act(async () => { render(<Harness />); });
  const link = screen.getByRole("button", { name: "batch-priority" });
  expect(vi.mocked(apiGetWithContext).mock.calls.some(([path]) => path.startsWith("/api/priorityclasses"))).toBe(false);
  fireEvent.click(link);
  await screen.findByText("PriorityClass: batch-priority");
  expect(await screen.findByText("Never")).toBeTruthy();
  expect(apiGetWithContext).toHaveBeenCalledWith("/api/priorityclasses/batch-priority", "test", "test", { signal: expect.anything() });
  fireEvent.click(within(screen.getByTestId("drawer-policy")).getByRole("button", { name: "Close drawer" }));
  expect(await screen.findByRole("button", { name: "batch-priority" })).toBeTruthy();
});

describe("PodDrawer terminal launch", () => {
  it("keeps a search Pod in its own context through the terminal POST", async () => {
    setApiDefaultContext("east");
    const post = vi.fn().mockResolvedValue(Response.json({ item: { id: "session-test" } }));
    vi.stubGlobal("fetch", post);
    let resolve!: (value: unknown) => void;
    vi.mocked(apiGet).mockReturnValue(new Promise(done => { resolve = done; }));
    render(<Harness search />);
    await waitFor(() => expect(apiGet).toHaveBeenCalledWith("/api/namespaces/prod/pods/api", "test", expect.objectContaining({ headers: { "X-Kview-Context": "west" } })));
    setApiDefaultContext("north");
    await act(async () => { resolve({ active: "west", item: { ...details, containers: [{ name: "app", state: "Running" }] } }); });
    const button = await screen.findByRole("button", { name: "Container shell" });
    await act(async () => { fireEvent.click(button); });
    expect(post).toHaveBeenCalledExactlyOnceWith("/api/sessions/terminal", expect.objectContaining({
      method: "POST", headers: expect.objectContaining({ "X-Kview-Context": "west" }),
    }));
  });

  it.each(["", "other"])("blocks sessions with an unconfirmed response context %s", async active => {
    vi.mocked(apiGet).mockResolvedValue({ active, item: { ...details, containers: [{ name: "app", state: "Running" }] } });
    const post = vi.fn();
    vi.stubGlobal("fetch", post);
    await act(async () => { render(<Harness />); });
    for (const name of ["Container shell", "Port forward"]) {
      const button = screen.getByRole("button", { name }) as HTMLButtonElement;
      expect(button.disabled).toBe(true);
      fireEvent.click(button);
    }
    expect(post).not.toHaveBeenCalled();
  });
  it.each([0, 1, 2])("keeps selection only when needed (%s running containers)", async (count) => {
    const containers = Array.from({ length: count }, (_, i) => ({ name: `container-${i}`, state: "Running", ready: true }));
    const post = vi.fn().mockResolvedValue(Response.json({ item: { id: "session-test" } }));
    vi.stubGlobal("fetch", post);
    vi.mocked(apiGet).mockResolvedValue({ active: "test", item: { ...details, containers: [...containers, { name: "finished", state: "Terminated" }] } });
    await act(async () => { render(<Harness />); });
    const button = screen.getByRole("button", { name: "Container shell" });
    expect((button as HTMLButtonElement).disabled).toBe(count === 0);
    await act(async () => { fireEvent.click(button); });
    if (count === 2) {
      expect(post).not.toHaveBeenCalled();
      expect(screen.getAllByRole("menuitem")).toHaveLength(2);
      await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name: "container-1" })); });
    } else expect(screen.queryByRole("menuitem")).toBeNull();
    expect(post).toHaveBeenCalledTimes(count ? 1 : 0);
    if (count) expect(JSON.parse(post.mock.calls[0][1].body)).toEqual({ namespace: "prod", pod: "api", container: `container-${count - 1}`, title: `api / container-${count - 1}` });
  });
});

describe("PodDrawer Object navigation", () => {
  it("paints generic Pod panel owners without opting in logs, YAML or auxiliary tabs", async () => {
    vi.mocked(apiGet).mockResolvedValue({ item: { ...details, summary: { ...details.summary, uid: "" } } });
    await act(async () => { render(<Harness />); });
    const shell = screen.getByTestId("drawer-pods");
    const tabs = shell.querySelector("[data-resource-drawer-tabs]")!;
    for (const label of ["Overview", "Containers", "Resources", "Networking", "Object"]) {
      await act(async () => { fireEvent.click(within(shell).getByRole("tab", { name: label })); });
      const owners = shell.querySelectorAll(".kview-native-scrollbar");
      expect(owners).toHaveLength(1);
      expect(getComputedStyle(owners[0]).overflow).toBe("auto");
      expect(shell.classList.contains("kview-native-scrollbar")).toBe(false);
      const body = owners[0].parentElement!;
      expect(getComputedStyle(body).overflow).toBe("hidden");
      // Object inserts its existing Details/YAML controls before the body.
      expect(label === "Object" ? tabs.nextElementSibling!.nextElementSibling : tabs.nextElementSibling).toBe(body);
    }
    fireEvent.click(within(shell).getByRole("button", { name: "YAML" }));
    expect(shell.querySelector(".kview-native-scrollbar")).toBeNull();
    for (const label of ["Logs", "Notes", "Resource Map"]) {
      await act(async () => { fireEvent.click(within(shell).getByRole("tab", { name: label })); });
      expect(shell.querySelector(".kview-native-scrollbar")).toBeNull();
    }
    expect(screen.getByText("Map content")).toBeTruthy();
  });

  it("keeps the shared tab boundary and insets floating Events/Logs labels inside the clipped body", async () => {
    vi.mocked(apiGet).mockImplementation(async (path) => path.endsWith("/events?limit=50&offset=0")
      ? { items: [], total: 0 } : { item: { ...details, summary: { ...details.summary, uid: "" },
        containers: [{ name: "fixture-container", state: "Running", ready: true }] } });
    await act(async () => { render(<Harness />); });
    const shell = screen.getByTestId("drawer-pods");
    const tabRow = shell.querySelector<HTMLElement>("[data-resource-drawer-tabs]")!;
    const width = getComputedStyle(shell).width;
    for (const label of ["Events", "Logs", "Object", "Notes"]) {
      await act(async () => { fireEvent.click(within(shell).getByRole("tab", { name: label })); });
      expect(getComputedStyle(tabRow).marginBottom).toBe("16px");
      const firstContent = tabRow.nextElementSibling!;
      expect(getComputedStyle(firstContent).marginTop).not.toMatch(/[1-9]/);
      if (label === "Events" || label === "Logs") {
        const controls = within(firstContent as HTMLElement).getByRole("group", { name: label === "Events" ? "Event controls" : "Log controls" });
        expect(getComputedStyle(firstContent).overflow).toBe("hidden");
        const inset = parseFloat(getComputedStyle(controls).paddingTop) || 0;
        for (const name of label === "Events" ? ["Container"] : ["Container", "Lines"]) {
          const select = within(controls).getByRole("combobox", { name });
          const floatingLabel = document.getElementById(select.getAttribute("aria-labelledby")!.split(" ")[0])!;
          expect(floatingLabel.getAttribute("data-shrink")).toBe("true");
          const style = getComputedStyle(floatingLabel);
          expect(style.position).toBe("absolute");
          expect(["top left", "left top"]).toContain(style.transformOrigin);
          const translate = style.transform.match(/translate\([^,]+,\s*(-?[\d.]+)px\)/);
          expect(translate).not.toBeNull();
          const labelTop = parseFloat(style.top) + Number(translate![1]);
          expect(labelTop).toBeLessThan(0);
          // jsdom has no layout: verify the actual CSS inset contains the label's
          // transformed top, not fabricated getBoundingClientRect geometry.
          expect(inset + labelTop).toBeGreaterThanOrEqual(0);
        }
        let element: Element | null = controls;
        while (element && element !== shell) {
          if (element !== controls) expect(getComputedStyle(element).paddingTop).not.toMatch(/[1-9]/);
          expect(getComputedStyle(element).marginTop).not.toMatch(/[1-9]/);
          element = element.parentElement;
        }
      }
      if (label === "Events") expect(within(shell).getAllByText("Events")).toHaveLength(1);
      if (label === "Object") expect(firstContent.getAttribute("aria-label")).toBe("Object view");
      if (label === "Notes") expect(firstContent.contains(screen.getByText("Operator notes"))).toBe(true);
      expect(getComputedStyle(shell).width).toBe(width);
    }
  });

  it("groups only Metadata/YAML, keeps direct shortcuts from other and auxiliary sections, and preserves YAML permission gating", async () => {
    vi.mocked(apiGet).mockResolvedValue({ item: details });
    await act(async () => { render(<Harness />); });
    const shell = screen.getByTestId("drawer-pods");
    const tabs = within(shell).getAllByRole("tab");
    expect(tabs.map((tab) => tab.getAttribute("aria-label") || tab.textContent)).toEqual([
      "Overview", "Containers", "Resources", "Networking", "Events", "Logs", "Object", "Resource Map", "Notes",
    ]);
    expect(screen.queryByRole("button", { name: "YAML" })).toBeNull();
    expect(screen.queryByText(details.yaml)).toBeNull();
    const shortcut = (key: string) => { shell.focus(); fireEvent.keyDown(shell, { key }); };
    shortcut("y");
    expect(screen.getByRole("tab", { name: "Object" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("button", { name: "YAML" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText(/apiVersion: v1/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Patch" }) as HTMLButtonElement).disabled).toBe(true);
    shortcut("m");
    expect(screen.getByRole("button", { name: "Details" }).getAttribute("aria-pressed")).toBe("true");
    expect(getComputedStyle(screen.getByRole("button", { name: "Details" })).textTransform).toBe("none");
    expect(screen.getByRole("button", { name: "Details" }).querySelector("svg")).toBeTruthy();
    expect(screen.getByRole("button", { name: "YAML" }).querySelector("svg")).toBeTruthy();
    expect(screen.getByText("navigation-fixture")).toBeTruthy();
    expect(screen.queryByText(/apiVersion: v1/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "YAML" }));
    expect(screen.getByText(/apiVersion: v1/)).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Resource Map" }));
    expect(screen.getByText("Map content")).toBeTruthy();
    shortcut("y");
    expect(screen.queryByText("Map content")).toBeNull();
    expect(screen.getByText(/apiVersion: v1/)).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Notes" }));
    shortcut("m");
    expect(screen.getByText("navigation-fixture")).toBeTruthy();
    expect(screen.queryByText("Operator notes")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Expand drawer to full screen" }));
    expect(screen.getByRole("button", { name: "Details" }).getAttribute("aria-pressed")).toBe("true");
    expect(getComputedStyle(screen.getByRole("button", { name: "Details" })).textTransform).toBe("none");
    expect(screen.getByRole("button", { name: "Details" }).querySelector("svg")).toBeTruthy();
    expect(screen.getByRole("button", { name: "YAML" }).querySelector("svg")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Restore drawer size" }));
    expect(screen.getByRole("tab", { name: "Object" }).getAttribute("aria-selected")).toBe("true");
    // Neither visiting Object nor entering the menu starts networking/events/log reads.
    expect(vi.mocked(apiGet).mock.calls.map(([path]) => path)).toEqual([
      "/api/namespaces/prod/pods/api",
      "/api/investigations/snapshots?kind=pods&namespace=prod&name=api", // Notes, explicitly visited above.
    ]);
  }, 20000);
});
