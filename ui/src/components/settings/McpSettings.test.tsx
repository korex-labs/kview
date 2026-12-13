// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import KeyboardProvider from "../../keyboard/KeyboardProvider";
import { defaultKeyboardSettings } from "../../settings";
import { UserSettingsProvider } from "../../settingsContext";
import SettingsView from "./SettingsView";
import McpSettings from "./McpSettings";

const props = { token: "ui-test", activeContext: "east", activeNamespace: "shop", namespaces: ["shop", "tools"] };
const idle = { available: true, availableContexts: ["east", "west"], endpoint: "http://localhost/mcp", grant: null };
const narrow = { allContexts: false, contexts: ["east"], allNamespaces: false, namespaces: ["shop"] };
const active = (ms = 900000) => ({ ...idle, grant: { ...narrow, id: "current", expiresAt: new Date(Date.now() + ms).toISOString() } });
const key = "synthetic-once";
const api = vi.fn<typeof fetch>();
const reply = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const grant = () => button("Grant access");
const consent = () => screen.getByRole("checkbox", { name: /authorize this wide access/ });
const body = (index: number) => JSON.parse(String(api.mock.calls[index][1]?.body));
function open(label: string) {
  fireEvent.mouseDown(screen.getByRole("combobox", { name: label }));
}
async function select(label: string, value: string, multiple = false) {
  open(label);
  const option = screen.getByRole("option", { name: value });
  fireEvent.click(option);
  if (multiple) fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
}
async function mount(overrides = {}) {
  const view = render(<McpSettings {...props} {...overrides} />);
  await screen.findByRole("button", { name: "Grant access" });
  return view;
}

beforeEach(() => {
  api.mockReset().mockImplementation(async () => reply(idle));
  vi.stubGlobal("fetch", api);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});

it("opens lazily in Integrations, issues a narrow grant once, masks, copies, forgets on exit and revokes by ID", async () => {
  const copy = vi.fn().mockResolvedValue(undefined);
  const previous = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: copy } });
  try {
    const state = active();
    api.mockResolvedValueOnce(reply(idle)).mockResolvedValueOnce(reply({ ...state, key })).mockResolvedValueOnce(reply(state));
    render(<UserSettingsProvider><KeyboardProvider settingsOpen keyboardSettings={defaultKeyboardSettings()}
      onSelectSection={vi.fn()} onOpenSettings={vi.fn()} onFocusGlobalSearch={vi.fn()}>
      <SettingsView {...props} contexts={[{ name: "east" }]} appState={{ v: 1, favouriteNamespacesByContext: {} }}
        setAppState={vi.fn()} onClose={vi.fn()} />
    </KeyboardProvider></UserSettingsProvider>);
    expect(api).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Integrations"));
    await screen.findByText(idle.endpoint);
    expect(api).toHaveBeenCalledWith("/api/mcp/access", expect.objectContaining({ method: "GET",
      headers: expect.objectContaining({ Authorization: `Bearer ${props.token}` }) }));
    fireEvent.click(grant());
    await screen.findByText("Active scope");
    expect(api.mock.calls[1][1]?.method).toBe("POST");
    expect(body(1)).toEqual({ ...narrow, durationMinutes: 15 });
    expect(document.body.innerHTML).not.toContain(key);
    fireEvent.click(button("Copy credential"));
    await screen.findByText("Credential copied.");
    expect(copy).toHaveBeenCalledWith(key);
    fireEvent.click(button("Reveal"));
    expect(screen.getByText(key)).toBeTruthy();
    expect(JSON.stringify([localStorage, sessionStorage])).not.toContain(key);
    fireEvent.click(screen.getByTestId("settings-nav-appearance"));
    expect(document.body.innerHTML).not.toContain(key);
    fireEvent.click(screen.getByTestId("settings-nav-integrations"));
    await screen.findByText("Namespaces: shop");
    expect(screen.queryByText("Reveal")).toBeNull();
    fireEvent.click(button("Revoke"));
    await screen.findByText("Grant access");
    expect(api.mock.calls[3][1]?.method).toBe("DELETE");
    expect(body(3)).toEqual({ id: "current" });
  } finally {
    if (previous) Object.defineProperty(navigator, "clipboard", previous);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

it("keeps empty selections narrow and rejects invalid or uncommitted free text, including after blur", async () => {
  await mount({ activeContext: "missing", activeNamespace: "" });
  expect(grant().disabled).toBe(true);
  await select("Contexts", "east", true);
  expect(grant().disabled).toBe(true);
  const input = screen.getByRole("combobox", { name: "Namespaces" });
  const type = (value: string) => fireEvent.change(input, { target: { value } });
  for (const invalid of ["Upper", "a.b", "-start", "end-", "a".repeat(64)]) {
    type(invalid);
    fireEvent.keyDown(input, { key: "Enter", keyCode: 13 });
    expect(button("Add").disabled).toBe(true);
    expect(grant().disabled).toBe(true);
  }
  type("a".repeat(63));
  fireEvent.click(button("Add"));
  expect(grant().disabled).toBe(false);
  type("pending");
  fireEvent.blur(input);
  expect(grant().disabled).toBe(true);
  expect(api).toHaveBeenCalledTimes(1);
  type("");
  await select("Contexts", "east", true);
  expect(grant().disabled).toBe(true);
});

it("submits multiple contexts and namespace chips only after consent to the final scope and expiry", async () => {
  await mount();
  await select("Contexts", "west", true);
  expect(grant().disabled).toBe(true);
  fireEvent.click(consent());
  const namespace = screen.getByRole("combobox", { name: "Namespaces" });
  fireEvent.change(namespace, { target: { value: "remote-only" } });
  fireEvent.blur(namespace);
  fireEvent.click(button("Add"));
  expect(screen.getByText("remote-only")).toBeTruthy();
  expect(grant().disabled).toBe(true);
  await select("Expiry", "4 hours");
  fireEvent.click(consent());
  api.mockResolvedValueOnce(reply({}, 409)).mockResolvedValueOnce(reply(active()));
  fireEvent.click(grant());
  await screen.findByText("Contexts: east");
  expect(body(1)).toEqual({ ...narrow, contexts: ["east", "west"], namespaces: ["shop", "remote-only"], durationMinutes: 240 });
  expect(api.mock.calls[2][1]?.method).toBe("GET");
  expect(screen.queryByText("Copy credential")).toBeNull();
});

it.each([[true, false], [false, true], [true, true]])("keeps All independent: contexts=%s namespaces=%s", async (allContexts, allNamespaces) => {
  await mount();
  if (allContexts) await select("Context scope", "All");
  if (allNamespaces) await select("Namespace scope", "All");
  expect(grant().disabled).toBe(true);
  fireEvent.click(consent());
  api.mockResolvedValueOnce(reply({ error: key }, 403));
  fireEvent.click(grant());
  await screen.findByText(/Could not confirm/);
  expect(document.body.innerHTML).not.toContain(key);
  expect(body(1)).toEqual({ allContexts, allNamespaces, contexts: allContexts ? [] : ["east"], namespaces: allNamespaces ? [] : ["shop"], durationMinutes: 15 });
});

it("aborts and ignores a late grant from a previous authentication identity", async () => {
  const view = await mount();
  let finish!: (response: Response) => void;
  api.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  fireEvent.click(grant());
  view.rerender(<McpSettings {...props} token="replacement" />);
  await screen.findByText("Grant access");
  expect(api.mock.calls[1][1]?.signal?.aborted).toBe(true);
  await act(async () => finish(reply({ ...active(), key })));
  expect(screen.queryByText("Reveal")).toBeNull();
  expect(grant().disabled).toBe(false);
});

it("drops a revealed credential at server expiry and refreshes without granting again", async () => {
  await mount();
  vi.useFakeTimers();
  api.mockResolvedValueOnce(reply({ ...active(1000), key }));
  await act(async () => { fireEvent.click(grant()); });
  fireEvent.click(button("Reveal"));
  expect(screen.getByText(key)).toBeTruthy();
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(document.body.innerHTML).not.toContain(key);
  expect(api.mock.calls.map(([, opts]) => opts?.method)).toEqual(["GET", "POST", "GET"]);
  expect(grant().disabled).toBe(false);
});
