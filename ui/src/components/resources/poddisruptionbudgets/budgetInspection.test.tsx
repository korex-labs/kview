// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ActiveContextProvider } from "../../../activeContext";
import { DataGrid } from "@mui/x-data-grid";
import BudgetTable from "./BudgetTable";
import type { ResourceListPageProps } from "../../shared/ResourceListPage";
import { useActiveContext } from "../../../activeContext";
import PodBudgets from "./PodBudgets";
import { getBudget, listBudgets, selectorText, statusCurrency, type Budget } from "./budgetApi";

vi.mock("../../shared/ResourceListPage", () => ({ default: function ListHarness(props: ResourceListPageProps<Budget & { id: string }>) {
  const context = useActiveContext();
  const [row, setRow] = React.useState<(Budget & { id: string })>();
  const [open, setOpen] = React.useState(false);
  React.useEffect(() => {
    const controller = new AbortController();
    void props.fetchRows(context, "initial", controller.signal).then(result => { if (!controller.signal.aborted) setRow(result.rows[0]); });
    return () => controller.abort();
  }, [context, props.fetchRows]);
  return <>{row && <div style={{ height: 200, width: 2400 }}><DataGrid disableVirtualization rows={[row]} columns={props.columns} onRowClick={() => setOpen(true)} /></div>}
    {props.renderDrawer({ open, selectedId: row?.id ?? null, selectedRow: row ?? null, onClose: () => setOpen(false), refetch: async () => {} })}</>;
} }));
// Keep the real identity dispatcher; stop at the unrelated Namespace detail boundary.
vi.mock("../namespaces/NamespaceDrawer", () => ({ default: ({ namespaceName, onClose }: { namespaceName: string; onClose: () => void }) =>
  <section aria-label={`Namespace: ${namespaceName}`}><button onClick={onClose}>Close namespace</button></section> }));
const get = vi.hoisted(() => vi.fn());
vi.mock("../../../api", async orig => ({ ...(await orig<typeof import("../../../api")>()), apiGetWithContext: get }));
vi.mock("../../layout/RightDrawer", () => ({ default: ({ children }: React.PropsWithChildren) => <div>{children}</div> }));
vi.mock("../../shared/ResourceDrawerShell", () => ({ default: ({ title, children, onClose }: React.PropsWithChildren<{ title: string; onClose: () => void }>) =>
  <section><h2>{title}</h2><button onClick={onClose}>Back</button>{children}</section> }));
const item: Budget = { name: "web-budget", namespace: "apps", uid: "budget-a", minAvailable: "80%", maxUnavailable: null,
  selector: { matchLabels: { app: "web" }, matchExpressions: [{ key: "service-tier", operator: "In", values: ["FrontEnd", "edge"] }] },
  currentHealthy: 3, desiredHealthy: 4, expectedPods: 5, disruptionsAllowed: 0, generation: 7, observedGeneration: 6 };
const view = (ctx: string, name = "web", labels = { app: "web", "service-tier": "edge" }) => <ActiveContextProvider value={ctx}><PodBudgets token="token" namespace="apps" name={name} uid={`uid-${name}`} labels={labels} /></ActiveContextProvider>;
afterEach(() => { cleanup(); get.mockReset(); });

it("lists only the selected namespace and opens detail with the selected row UID", async () => {
  get.mockResolvedValueOnce({ active: "alpha", items: [item] }).mockResolvedValueOnce({ active: "alpha", item: { ...item, uid: "replacement" } });
  render(<ActiveContextProvider value="alpha"><BudgetTable namespace="apps" token="t" /></ActiveContextProvider>);
  const row = await screen.findByRole("gridcell", { name: item.name });
  expect(screen.getByText("service-tier In (FrontEnd, edge)")).toBeTruthy();
  expect(screen.getByText("Stale")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "apps" }));
  await screen.findByRole("region", { name: "Namespace: apps" });
  expect(screen.queryByText(/PodDisruptionBudget:/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Close namespace" }));
  expect(get.mock.calls.map(c => c[0])).toEqual(["/api/poddisruptionbudgets?namespace=apps"]);
  fireEvent.click(row); await screen.findByText(/This disruption budget was replaced/);
  const detail = screen.getByRole("heading", { name: "PodDisruptionBudget: web-budget" }).closest("section")!;
  expect(within(detail).queryByText("80%")).toBeNull();
});
it("automatically reads matching budgets, then the selected detail; Back keeps the lookup", async () => {
  get.mockResolvedValueOnce({ active: "alpha", items: [item] }).mockResolvedValueOnce({ active: "alpha", item });
  render(view("alpha"));
  expect(screen.queryByRole("button", { name: "Load budgets" })).toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: item.name }));
  await screen.findByText("80%");
  const detail = screen.getByRole("heading", { name: "PodDisruptionBudget: web-budget" }).closest("section")!;
  for (const text of ["0", "Stale", "app", "web", "service-tier In (FrontEnd, edge)"]) expect(within(detail).getByText(text)).toBeTruthy();
  expect(get.mock.calls.map(c => c.slice(0, 3))).toEqual([
    ["/api/poddisruptionbudgets?namespace=apps", "token", "alpha"],
    ["/api/poddisruptionbudgets/web-budget?namespace=apps", "token", "alpha"],
  ]);
  fireEvent.click(screen.getByRole("button", { name: "apps" }));
  await screen.findByRole("region", { name: "Namespace: apps" });
  fireEvent.click(screen.getByRole("button", { name: "Close namespace" }));
  expect(screen.getByText("80%")).toBeTruthy();
  fireEvent.click(screen.getByText("Back"));
  expect(screen.getByRole("table", { name: "Matching disruption budgets" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Load budgets" })).toBeNull();
  expect(screen.getByRole("button", { name: item.name })).toBeTruthy(); expect(get).toHaveBeenCalledTimes(2);
});
it("drops obsolete responses, distinguishes denial from no matches, and permits retry", async () => {
  let resolve!: (value: unknown) => void;
  get.mockImplementationOnce(() => new Promise(r => { resolve = r; })).mockRejectedValueOnce({ status: 403 }).mockResolvedValueOnce({ active: "beta", items: [] });
  const { rerender } = render(view("old"));
  expect(screen.getByRole("progressbar", { name: "Loading disruption budgets" })).toBeTruthy();
  const signal = get.mock.calls[0][3].signal;
  rerender(view("beta")); expect(signal.aborted).toBe(true);
  await screen.findByRole("alert");
  await act(async () => resolve({ active: "alpha", items: [item] }));
  expect(screen.queryByText(item.name)).toBeNull(); expect(screen.queryByText(/No disruption budgets/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry" })); await screen.findByText("No disruption budgets select this Pod.");
});
it("reuses the list across Pods and recomputes when loaded labels change", async () => {
  get.mockResolvedValueOnce({ active: "reuse", items: [item] });
  const { rerender } = render(view("reuse"));
  await screen.findByRole("button", { name: item.name });
  rerender(view("reuse", "other", { app: "db", "service-tier": "edge" }));
  await screen.findByText("No disruption budgets select this Pod.");
  rerender(view("reuse", "other"));
  expect(screen.getByRole("button", { name: item.name })).toBeTruthy();
  expect(get.mock.calls.map(call => call[0])).toEqual(["/api/poddisruptionbudgets?namespace=apps"]);
});
it("makes no request without Pod metadata or active context", () => {
  const { rerender } = render(view(""));
  rerender(<ActiveContextProvider value="alpha"><PodBudgets token="t" namespace="apps" name="web" /></ActiveContextProvider>);
  expect(screen.getByText(/Pod labels or context unavailable/)).toBeTruthy();
  expect(get).not.toHaveBeenCalled();
});
it("separates nil, empty and missing selectors and unobserved status", () => {
  expect(selectorText(null)).toBe("No Pods"); expect(selectorText({})).toBe("All Pods in namespace");
  expect(selectorText(undefined)).toBe("Unknown");
  expect(statusCurrency({ ...item, observedGeneration: 0 })).toBe("Not yet verified");
  expect(statusCurrency({ ...item, observedGeneration: item.generation })).toBe("Current");
});
it("never falls back to all namespaces or accepts a replaced budget or malformed list", async () => {
  const scope = { namespace: "apps", context: "alpha", token: "t" };
  await expect(listBudgets({ ...scope, namespace: "" })).rejects.toThrow(); expect(get).not.toHaveBeenCalled();
  get.mockResolvedValueOnce({ active: "alpha", items: null }).mockResolvedValueOnce({ active: "alpha", item });
  await expect(listBudgets(scope)).rejects.toThrow("unavailable");
  expect(get.mock.calls[0][0]).toBe("/api/poddisruptionbudgets?namespace=apps");
  await expect(getBudget(scope, item.name, "old-uid")).rejects.toThrow("replaced");
});
