// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ActiveContextProvider } from "../../../activeContext";
import IngressDrawer from "../ingresses/IngressDrawer";

const mocks = vi.hoisted(() => ({ ingress: vi.fn(), get: vi.fn() }));
vi.mock("../../../utils/resourceDrawerFetch", () => ({ fetchNamespacedResourceDetailWithWarnings: mocks.ingress }));
vi.mock("../../../api", async original => ({ ...await original<typeof import("../../../api")>(), apiGetWithContext: mocks.get }));
vi.mock("../../../utils/useResourceSignals", () => ({ default: () => ({ signals: [] }) }));
vi.mock("../../layout/RightDrawer", () => ({ default: ({ children }: React.PropsWithChildren) => <div>{children}</div> }));
vi.mock("../../shared/ResourceDrawerShell", () => ({ default: ({ title, onClose, children }: React.PropsWithChildren<{ title: React.ReactNode; onClose: () => void }>) =>
  <section><h2>{title}</h2><button onClick={onClose}>Close {typeof title === "string" ? title : "Ingress"}</button>{children}</section> }));
vi.mock("../ingresses/IngressActions", () => ({ default: () => null }));
vi.mock("../services/ServiceDrawer", () => ({ default: () => null }));
vi.mock("../namespaces/NamespaceDrawer", () => ({ default: () => null }));
vi.mock("../../shared/AttentionSummary", () => ({ default: () => null }));
vi.mock("../../shared/MetadataSection", () => ({ default: () => null }));

afterEach(() => { cleanup(); vi.resetAllMocks(); });
const view = (context: string) => <ActiveContextProvider value={context}><IngressDrawer open token="token" namespace="apps" ingressName="front" onClose={() => {}} /></ActiveContextProvider>;
const detail = (ingressClassRef: string) => ({ item: { summary: { name: "front", ingressClassRef, ingressClassName: "display-only" } }, warningEvents: [] });
it("opens an explicit class on demand, preserves the Ingress tab on close and never follows an inferred class", async () => {
  mocks.ingress.mockResolvedValueOnce(detail("edge")).mockResolvedValueOnce(detail(""));
  mocks.get.mockResolvedValueOnce({ active: "alpha", item: { name: "edge", uid: "class-one", controller: "example.test/controller", isDefault: false,
    parametersRef: { kind: "Parameters", name: "settings", scope: "Cluster" } } });
  const page = render(view("alpha"));
  fireEvent.click(await screen.findByRole("tab", { name: "Metadata" }));
  expect(mocks.get).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "edge" }));
  await screen.findByText("example.test/controller");
  expect(screen.getByText("Parameters/settings")).toBeTruthy();
  expect(mocks.get).toHaveBeenCalledExactlyOnceWith("/api/ingressclasses/edge", "token", "alpha", { signal: expect.anything() });
  fireEvent.click(screen.getByRole("button", { name: "Close IngressClass: edge" }));
  expect(screen.getByRole("button", { name: "edge" })).toBeTruthy();
  page.rerender(view("beta"));
  fireEvent.click(await screen.findByRole("tab", { name: "Metadata" }));
  expect(screen.queryByRole("button", { name: "display-only" })).toBeNull();
  expect(screen.queryByRole("button", { name: "edge" })).toBeNull();
  expect(mocks.ingress.mock.calls.map(([options]) => options.contextName)).toEqual(["alpha", "beta"]);
  expect(mocks.get).toHaveBeenCalledTimes(1);
});
