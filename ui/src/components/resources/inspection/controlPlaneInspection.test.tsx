// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ActiveContextProvider, useActiveContext } from "../../../activeContext";
import type { ResourceListPageProps } from "../../shared/ResourceListPage";
import ControlPlaneTable from "./ControlPlaneTable";
import InspectionDrawer from "./InspectionDrawer";
import type { InspectionItem } from "./inspectionApi";

// A small list-page harness drives the resource's real fetch and renderDrawer callbacks.
vi.mock("../../shared/ResourceListPage", () => ({ default: function ListHarness(props: ResourceListPageProps<InspectionItem & { id: string }>) {
  const context = useActiveContext();
  const [rows, setRows] = React.useState<(InspectionItem & { id: string })[]>([]);
  const [selected, select] = React.useState<string | null>(null);
  React.useEffect(() => {
    const controller = new AbortController();
    void props.fetchRows(context, "initial", controller.signal).then(result => { if (!controller.signal.aborted) setRows(result.rows); });
    return () => controller.abort();
  }, [props.fetchRows, context]);
  return <>{rows.map(row => <button key={row.id} onClick={() => select(row.id)}>{row.name}</button>)}
    {props.renderDrawer({ open: !!selected, selectedId: selected, selectedRow: rows.find(row => row.id === selected) || null, onClose: () => select(null), refetch: async () => {} })}</>;
} }));

const get = vi.hoisted(() => vi.fn());
vi.mock("../../../api", async importOriginal => ({ ...(await importOriginal<typeof import("../../../api")>()), apiGetWithContext: get }));
vi.mock("../../layout/RightDrawer", () => ({ default: ({ children }: React.PropsWithChildren) => <div>{children}</div> }));
vi.mock("../../shared/ResourceDrawerShell", () => ({ default: ({ title, children, onClose }: React.PropsWithChildren<{ title: string; onClose: () => void }>) =>
  <section><h2>{title}</h2><button onClick={onClose}>Close drawer</button>{children}</section> }));

afterEach(() => { cleanup(); get.mockReset(); });
const scoped = (node: React.ReactNode, context = "alpha") => <ActiveContextProvider value={context}>{node}</ActiveContextProvider>;
const row = { name: "v1.example.test", uid: "one" };
const drawer = <InspectionDrawer open resource="apiservices" {...row} token="token" onClose={() => {}} />;

it("reads one APIService only after selection; shows the reported condition and service route", async () => {
  get.mockResolvedValueOnce({ active: "alpha", items: [row, { name: "v1.", uid: "local" }] })
    .mockResolvedValueOnce({ active: "alpha", item: { ...row, local: false, serviceRef: { name: "adapter", namespace: "system", port: 443 }, available: "False",
      conditions: [{ type: "Available", status: "False", reason: "MissingEndpoints", message: "No endpoints reported" }] } });
  render(scoped(<ControlPlaneTable resource="apiservices" token="token" />));
  const first = await screen.findByRole("button", { name: row.name });
  expect(get).toHaveBeenCalledTimes(1);
  fireEvent.click(first);
  await screen.findByText("MissingEndpoints");
  expect(screen.getByText("system/adapter:443")).toBeTruthy();
  expect(screen.getByText("No endpoints reported")).toBeTruthy();
  expect(get.mock.calls.map(call => call.slice(0, 3))).toEqual([["/api/apiservices", "token", "alpha"], [`/api/apiservices/${row.name}`, "token", "alpha"]]);
});

it.each(["validatingwebhookconfigurations", "mutatingwebhookconfigurations"] as const)("inspects %s rules, policy and destinations without contacting either target", async resource => {
  const config = { name: "check", uid: "c", webhookCount: 2 };
  get.mockResolvedValueOnce({ active: "alpha", items: [config] }).mockResolvedValueOnce({ active: "alpha", item: { ...config, webhooks: [
    { name: "check.example.test", failurePolicy: "Fail", destination: { type: "service", serviceRef: { name: "check", namespace: "system", path: "/validate", port: 443 } },
      rules: [{ operations: ["CREATE"], apiGroups: [""], apiVersions: ["v1"], resources: ["pods"], scope: "Namespaced" }] },
    { name: "other.example.test", failurePolicy: null, destination: { type: "url", url: "https://example.test" }, rules: [] },
  ] } });
  render(scoped(<ControlPlaneTable resource={resource} token="token" />));
  fireEvent.click(await screen.findByRole("button", { name: "check" }));
  await screen.findByText("Fail");
  for (const value of ["CREATE", "core", "v1", "pods", "Namespaced", "system/check:443/validate", "https://example.test"]) expect(screen.getByText(value)).toBeTruthy();
  expect(screen.queryByRole("link")).toBeNull();
  expect(get.mock.calls.map(call => call[0])).toEqual([`/api/${resource}`, `/api/${resource}/check`]);
});

it("discards late results across contexts, distinguishes denial from absence and retries in the new context", async () => {
  let resolve!: (value: unknown) => void;
  get.mockImplementationOnce(() => new Promise(done => { resolve = done; })).mockRejectedValueOnce({ status: 403 })
    .mockRejectedValueOnce({ status: 404 }).mockResolvedValueOnce({ active: "beta", item: { ...row, local: true, available: null } });
  const view = render(scoped(drawer));
  const signal = get.mock.calls[0][3].signal;
  view.rerender(scoped(drawer, "beta"));
  await screen.findByText(/access denied/i);
  expect(signal.aborted).toBe(true);
  await act(async () => resolve({ active: "alpha", item: { ...row, available: "obsolete" } }));
  expect(screen.queryByText("obsolete")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await screen.findByText(/not found/i);
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await screen.findByText("Local");
  expect(screen.getByText("Unknown")).toBeTruthy();
  expect(get.mock.calls.map(call => call[2])).toEqual(["alpha", "beta", "beta", "beta"]);
});

it("rejects a same-name replacement", async () => {
  get.mockResolvedValueOnce({ active: "alpha", item: { ...row, uid: "two", available: "True" } });
  render(scoped(drawer));
  await screen.findByText(/resource was replaced/i);
  expect(screen.queryByText("True")).toBeNull();
});
