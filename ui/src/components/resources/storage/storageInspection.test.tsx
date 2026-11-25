// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ActiveContextProvider } from "../../../activeContext";
import AttachmentLookup from "./AttachmentLookup";
import StorageDrawer from "./StorageDrawer";
import StorageLink from "./StorageLink";
import StorageTable from "./StorageTable";
import type { ResourceListPageProps } from "../../shared/ResourceListPage";
import { useActiveContext } from "../../../activeContext";
import type { StorageItem } from "./storageApi";

// A small list-page harness drives the resource's real fetch and renderDrawer callbacks.
vi.mock("../../shared/ResourceListPage", () => ({ default: function ListHarness(props: ResourceListPageProps<StorageItem & { id: string }>) {
  const context = useActiveContext();
  const [rows, setRows] = React.useState<(StorageItem & { id: string })[]>([]);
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
// Keep the real nested storage drawer; represent other existing resource drawers by identity.
vi.mock("../../shared/ResourceIdentityDrawer", () => ({ default: ({ identity, token, onClose }: {
  identity: { resource: string; name: string; namespace?: string }; token: string; onClose: () => void;
}) => identity.resource === "volumeattachments" ? <StorageDrawer open resource="volumeattachments" name={identity.name} token={token} onClose={onClose} /> :
  <aside>{[identity.resource, identity.namespace, identity.name].filter(Boolean).join("/")}<button onClick={onClose}>Back</button></aside> }));
afterEach(() => { cleanup(); get.mockReset(); });
const scoped = (node: React.ReactNode, context = "alpha") => <ActiveContextProvider value={context}>{node}</ActiveContextProvider>;

it("reads attachments only on demand and returns from Node and attachment to the original PV results", async () => {
  const item = { name: "attachment-a", nodeName: "node-a", persistentVolumeName: "data", attached: false, attachError: "Attach failed" };
  get.mockResolvedValueOnce({ items: [item] }).mockResolvedValueOnce({ item: { ...item, attachError: "driver: attachment timed out", detachError: "driver: still attached" } });
  render(scoped(<AttachmentLookup token="t" pv="data" />));
  expect(get).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Check volume attachments" }));
  fireEvent.click(await screen.findByRole("button", { name: item.name }));
  await screen.findByText("driver: attachment timed out");
  expect(screen.getByText("driver: still attached")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "node-a" }));
  expect(screen.getByText("nodes/node-a")).toBeTruthy();
  fireEvent.click(screen.getByText("Back"));
  expect(screen.getByText("driver: attachment timed out")).toBeTruthy();
  fireEvent.click(screen.getByText("Close drawer"));
  expect(screen.queryByText("driver: attachment timed out")).toBeNull();
  expect(screen.getByRole("button", { name: item.name })).toBeTruthy();
  expect(get.mock.calls.map(call => call.slice(0, 3))).toEqual([
    ["/api/volumeattachments?pv=data", "t", "alpha"], ["/api/volumeattachments/attachment-a", "t", "alpha"],
  ]);
});

it.each([[403, /access denied/i], [404, /not found/i]] as const)("keeps HTTP %i distinct from a successful empty lookup", async (status, message) => {
  get.mockRejectedValueOnce({ status }).mockResolvedValueOnce({ items: [] });
  render(scoped(<AttachmentLookup token="t" pv="data" />));
  const check = screen.getByRole("button", { name: "Check volume attachments" });
  fireEvent.click(check);
  expect((await screen.findByRole("alert")).textContent).toMatch(message);
  expect(screen.queryByText(/no VolumeAttachments/i)).toBeNull();
  fireEvent.click(check);
  await screen.findByText(/no VolumeAttachments/i);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("drops obsolete reads across contexts even when transport ignores cancellation; preserves null expansion", async () => {
  let finish!: (value: unknown) => void;
  get.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce({ item: {
    name: "fast", provisioner: "current", isDefault: true, volumeBindingMode: "WaitForFirstConsumer", reclaimPolicy: "Retain", allowVolumeExpansion: null,
  } });
  const drawer = <StorageDrawer open resource="storageclasses" name="fast" token="t" onClose={() => {}} />;
  const view = render(scoped(drawer));
  const old = get.mock.calls[0][3].signal;
  view.rerender(scoped(drawer, "beta"));
  await screen.findByText("WaitForFirstConsumer");
  expect(get.mock.calls[1].slice(0, 3)).toEqual(["/api/storageclasses/fast", "t", "beta"]);
  expect(screen.getByText("—")).toBeTruthy();
  expect(old.aborted).toBe(true);
  await act(async () => finish({ item: { name: "fast", provisioner: "obsolete" } }));
  expect(screen.queryByText("obsolete")).toBeNull();
  expect(screen.getByText("current")).toBeTruthy();
});

it.each(["storageclasses", "volumeattachments"] as const)("loads %s once and reads only the selected detail", async resource => {
  const row = { name: "first", uid: "uid-a" };
  get.mockResolvedValueOnce({ items: [row, { name: "second", uid: "uid-b" }] }).mockResolvedValueOnce({ item: { ...row, uid: "replacement" } });
  render(scoped(<StorageTable resource={resource} token="t" />));
  const first = await screen.findByRole("button", { name: "first" });
  expect(get).toHaveBeenCalledTimes(1);
  fireEvent.click(first);
  await screen.findByText(/resource was replaced/i);
  expect(get.mock.calls.map(call => call.slice(0, 3))).toEqual([[`/api/${resource}`, "t", "alpha"], [`/api/${resource}/first`, "t", "alpha"]]);
});

it("opens a claim in its Pod namespace and closes the nested drawer on context replacement", () => {
  const link = <StorageLink token="t" resource="persistentvolumeclaims" namespace="apps" name="claim" />;
  const view = render(scoped(link));
  fireEvent.click(screen.getByRole("button", { name: "claim" }));
  expect(screen.getByText("persistentvolumeclaims/apps/claim")).toBeTruthy();
  view.rerender(scoped(link, "beta"));
  expect(screen.queryByText("persistentvolumeclaims/apps/claim")).toBeNull();
  expect(get).not.toHaveBeenCalled();
});
