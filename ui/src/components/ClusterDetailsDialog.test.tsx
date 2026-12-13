// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import ClusterDetailsButton from "./ClusterDetailsDialog";

vi.mock("../connectionState", () => ({ notifyApiSuccess: vi.fn(), notifyApiFailure: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const first = {
  context: "reader", cluster: "shared", namespace: "blue", user: "user-a", authType: "exec",
  endpoint: "https://shared.example:6443", status: "reachable", version: "v1.32.0", checkedAt: "2026-01-02T03:04:05Z",
};
const second = { ...first, context: "writer", namespace: "green", user: "user-b", status: "forbidden", version: "" };
const third = { ...first, context: "other", cluster: "unrelated", endpoint: "https://other.example" };

function mount() {
  const pending: Array<(response: Response) => void> = [];
  // Deliberately ignore abort so late completions still reach the API client.
  const request = vi.fn((_path: string, _init: RequestInit) => new Promise<Response>(resolve => pending.push(resolve)));
  vi.stubGlobal("fetch", request);
  const view = render(<ClusterDetailsButton context={first.context} token="fixture" />);
  return {
    request,
    select: (context: string, token = "fixture") => view.rerender(<ClusterDetailsButton context={context} token={token} />),
    respond: (index: number, body: unknown) => act(async () => {
      pending[index](new Response(JSON.stringify(body)));
    }),
  };
}

function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}

it("requests only the opened context and downloads only its credential-free configuration after a switch", async () => {
  const create = vi.fn((_blob: Blob) => "blob:template");
  const revoke = vi.fn();
  vi.stubGlobal("URL", Object.assign(class extends URL {}, { createObjectURL: create, revokeObjectURL: revoke }));
  const download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  const { request, select, respond } = mount();
  expect(request).not.toHaveBeenCalled();
  click("Cluster details");
  expect(request).toHaveBeenCalledWith("/api/cluster/details", expect.objectContaining({
    headers: { Authorization: "Bearer fixture", "X-Kview-Context": first.context },
  }));
  select(second.context);
  expect(request.mock.calls[0][1].signal?.aborted).toBe(true);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(request).toHaveBeenCalledTimes(1);
  click("Cluster details");
  expect(request.mock.calls[1][1].headers).toMatchObject({ "X-Kview-Context": second.context });
  await respond(1, {
    ...second, endpoint: "https://hidden:secret@shared.example:6443/private?token=secret#hidden",
    token: "secret", exec: { command: "/private" }, contexts: [first, third],
  });
  await respond(0, first);
  for (const value of [second.context, second.cluster, second.namespace, second.user, second.authType,
    second.status, second.endpoint, second.checkedAt]) expect(screen.getByText(value)).toBeTruthy();
  expect(screen.getByRole("dialog").textContent).not.toMatch(/hidden|private|secret|user-a|unrelated/);
  click("Download incomplete template");
  expect(download).toHaveBeenCalledTimes(1);
  expect(revoke).toHaveBeenCalledWith("blob:template");
  const text = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(create.mock.calls[0][0]);
  });
  expect(JSON.parse(text)).toEqual({
    apiVersion: "v1", kind: "Config", "current-context": "writer", users: [],
    clusters: [{ name: "shared", cluster: { server: second.endpoint } }],
    contexts: [{ name: "writer", context: { cluster: "shared", namespace: "green" } }],
  });
  expect(request).toHaveBeenCalledTimes(2);
  select(third.context);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByText(second.user)).toBeNull();
});

it("aborts on close and auth replacement, including when reopening the same context", async () => {
  const { request, select, respond } = mount();
  click("Cluster details");
  click("Close");
  expect(request.mock.calls[0][1].signal?.aborted).toBe(true);
  click("Cluster details");
  select(first.context, "replacement");
  expect(request.mock.calls[1][1].signal?.aborted).toBe(true);
  expect(screen.queryByRole("dialog")).toBeNull();
  click("Cluster details");
  expect(request.mock.calls[2][1].headers).toMatchObject({ Authorization: "Bearer replacement" });
  await respond(1, first);
  await respond(0, first);
  expect(screen.queryByText(first.user)).toBeNull();
  expect(screen.queryByText(/Download/)).toBeNull();
  await respond(2, { ...first, user: "new-user", status: "unavailable" });
  expect(screen.getByText("new-user")).toBeTruthy();
  expect(screen.getByText("unavailable")).toBeTruthy();
  select(first.context);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it.each([third, { ...first, status: "invalid" }, { ...first, endpoint: "file:///private" }])(
  "rejects mismatched or invalid details without displaying or exporting them", async body => {
    const { respond } = mount();
    click("Cluster details");
    await respond(0, body);
    expect(screen.getByRole("alert").textContent).toContain("Could not load");
    expect(screen.queryByText(body.user)).toBeNull();
    expect(screen.queryByText(/Download/)).toBeNull();
  },
);
