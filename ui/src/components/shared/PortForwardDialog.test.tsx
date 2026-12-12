// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ActiveContextProvider } from "../../activeContext";
import { createPortForwardSession } from "../../sessionsApi";
import PortForwardDialog from "./PortForwardDialog";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const conflict = () => Response.json({ error: { code: "local_port_in_use", message: "occupied" } }, { status: 409 });
function view(context = "first", token = "fixture") {
  const request = { namespace: "ns", pod: "pod", remotePort: 80, localPort: 8080 };
  return <ActiveContextProvider value={context}><PortForwardDialog open targetLabel="Pod: ns/pod" localPort="8080" remotePort="80"
    onChangeRemotePort={() => {}} onChangeLocalPort={() => {}} onClose={() => {}}
    onSubmit={() => { void createPortForwardSession(request, token).catch(() => {}); }} /></ActiveContextProvider>;
}
it("does not fall back to a global context for an unbound forward", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  await expect(createPortForwardSession({ namespace: "ns", pod: "pod", remotePort: 80 }, "fixture"))
    .rejects.toThrow("Missing port-forward context");
  expect(fetch).not.toHaveBeenCalled();
});

async function click(name: string) {
  await act(async () => { fireEvent.click(screen.getByRole("button", { name })); });
}

it("keeps Start explicit and sends free-port intent only on the retry click", async () => {
  const fetch = vi.fn().mockImplementationOnce(conflict).mockImplementationOnce(conflict).mockResolvedValueOnce(Response.json({}));
  vi.stubGlobal("fetch", fetch);
  render(view());
  await click("Start");
  expect(screen.getByText(/Local port 8080 is already in use/)).toBeTruthy();
  expect(fetch).toHaveBeenCalledTimes(1);
  await click("Start");
  await click("Use a free port");
  const requests = fetch.mock.calls.map(([, opts]) => JSON.parse(opts.body));
  const explicit = { namespace: "ns", pod: "pod", remotePort: 80, localPort: 8080 };
  expect(requests).toEqual([explicit, explicit, { namespace: "ns", pod: "pod", remotePort: 80, freePort: true }]);
  expect(fetch.mock.calls.map(([, opts]) => opts.headers["X-Kview-Context"])).toEqual(["first", "first", "first"]);
});

it("does not offer retry for an unrelated 409 or a late conflict from another context", async () => {
  let finish!: (response: Response) => void;
  const fetch = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(Response.json({ error: { code: "different", message: "address already in use" } }, { status: 409 }));
  vi.stubGlobal("fetch", fetch);
  const ui = render(view());
  await click("Start");
  ui.rerender(view("second"));
  await act(async () => finish(conflict()));
  expect(screen.queryByText("Use a free port")).toBeNull();
  await click("Start");
  expect(screen.queryByText("Use a free port")).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("does not transfer retry authority to a different credential", async () => {
  const fetch = vi.fn().mockImplementation(conflict);
  vi.stubGlobal("fetch", fetch);
  const ui = render(view());
  await click("Start");
  ui.rerender(view("first", "other"));
  await click("Use a free port");
  expect(fetch).toHaveBeenCalledTimes(1);
});
