// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import KeyboardProvider from "../../keyboard/KeyboardProvider";
import { defaultKeyboardSettings } from "../../settings";
import { UserSettingsProvider } from "../../settingsContext";
import SettingsView from "./SettingsView";
import McpSettings from "./McpSettings";

const props = { token: "ui-test", activeContext: "east", activeNamespace: "shop", namespaces: ["shop", "tools"] };
const idle = { available: true, persistenceAvailable: false, availableContexts: ["east", "west"], endpoint: "http://localhost/mcp", grants: [], limit: 16 };
const narrow = { allContexts: false, rules: [{ context: "east", allNamespaces: false, namespaces: ["shop"] }] };
const active = (ms = 900000) => ({ ...idle, createdId: "current", grants: [{ ...narrow, id: "current", expiresAt: new Date(Date.now() + ms).toISOString() }] });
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
  fireEvent.click(await screen.findByRole("button", { name: "New grant" }));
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
    expect(screen.queryByLabelText("Grant name (optional)")).toBeNull();
    fireEvent.click(button("New grant"));
    expect(screen.getByRole("dialog", { name: "New MCP grant" })).toBeTruthy();
    expect(api).toHaveBeenCalledWith("/api/mcp/access", expect.objectContaining({ method: "GET",
      headers: expect.objectContaining({ Authorization: `Bearer ${props.token}` }) }));
    fireEvent.click(grant());
    await screen.findByText("Active grants (1/16)");
    expect(api.mock.calls[1][1]?.method).toBe("POST");
    expect(body(1)).toEqual({ ...narrow, durationMinutes: 15 });
    expect(document.body.innerHTML).not.toContain(key);
    fireEvent.click(button("Copy credential"));
    await screen.findByText("Credential copied.");
    expect(copy).toHaveBeenCalledWith(key);
    fireEvent.click(button("Reveal"));
    expect(screen.getByText(key)).toBeTruthy();
    expect(JSON.stringify([localStorage, sessionStorage])).not.toContain(key);
    fireEvent.click(button("Done"));
    expect(document.body.innerHTML).not.toContain(key);
    fireEvent.click(screen.getByTestId("settings-nav-appearance"));
    expect(document.body.innerHTML).not.toContain(key);
    fireEvent.click(screen.getByTestId("settings-nav-integrations"));
    await screen.findByText("east: shop");
    expect(screen.queryByText("Reveal")).toBeNull();
    fireEvent.click(button("Revoke"));
    fireEvent.click(button("Revoke grant"));
    await screen.findByText("New grant");
    expect(api.mock.calls[3][1]?.method).toBe("DELETE");
    expect(body(3)).toEqual({ id: "current" });
  } finally {
    if (previous) Object.defineProperty(navigator, "clipboard", previous);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

it("keeps independent named grants and revokes only the chosen one", async () => {
  const first = active(86400000 * 30);
  api.mockResolvedValueOnce(reply(first));
  await mount();
  fireEvent.change(screen.getByLabelText("Grant name (optional)"), { target: { value: "Assistant" } });
  await select("Expiry", "90 days");
  const other = { ...active(86400000 * 90).grants[0], id: "second", label: "Assistant" };
  api.mockResolvedValueOnce(reply({ ...first, grants: [...first.grants, other], createdId: other.id, key }));
  fireEvent.click(grant());
  await screen.findByText("Assistant · second");
  expect(body(1)).toEqual({ ...narrow, label: "Assistant", durationMinutes: 129600 });
  fireEvent.click(button("Done"));
  expect(screen.getByRole("table", { name: "Active MCP grants" })).toBeTruthy();
  expect(screen.getAllByText("Revoke")).toHaveLength(2);
  api.mockResolvedValueOnce(reply(first));
  fireEvent.click(screen.getAllByText("Revoke")[0]);
  expect(screen.getByRole("dialog", { name: "Revoke MCP grant?" }).textContent).toContain("Assistant");
  fireEvent.click(button("Revoke grant"));
  await screen.findByText("Active grants (1/16)");
  expect(body(2)).toEqual({ id: "second" });
  expect(screen.queryByText("Reveal")).toBeNull();
});

it("grants history and relationship access only by explicit selection", async () => {
  await mount();
  for (const name of [/Signal history/, /Resource map/]) {
    const control = screen.getByRole("checkbox", { name });
    expect((control as HTMLInputElement).checked).toBe(false);
    fireEvent.click(control);
  }
  api.mockResolvedValueOnce(reply({ ...active(), grants: [{ ...active().grants[0], history: true, resourceMap: true }], key }));
  fireEvent.click(grant());
  fireEvent.click(await screen.findByText("Done"));
  fireEvent.click(button("Details"));
  await screen.findByText("Signal history · last 24 hours");
  expect(screen.getByText("Resource map · direct relationships")).toBeTruthy();
  expect(body(1)).toEqual({ ...narrow, durationMinutes: 15, history: true, resourceMap: true });
});

it("keeps empty selections narrow and rejects invalid or uncommitted free text, including after blur", async () => {
  await mount({ activeContext: "missing", activeNamespace: "" });
  expect(grant().disabled).toBe(true);
  await select("Contexts", "east", true);
  expect(grant().disabled).toBe(true);
  const input = screen.getByRole("combobox", { name: "Namespaces for east" });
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
  expect(api.mock.calls.some(([, options]) => options?.method === "POST")).toBe(false);
  type("");
  await select("Contexts", "east", true);
  expect(grant().disabled).toBe(true);
});

const chooser = (context: string) => screen.getByRole("combobox", { name: `Namespaces for ${context}` });
const rule = (context: string) => within(screen.getByRole("group", { name: `Rule for ${context}` }));
const suggestions = (context: string, namespaces: string[], truncated = false) => reply({ context, namespaces, source: "cache", truncated });

it("keeps controls top aligned with validation below empty context and namespace fields", async () => {
  await mount({ activeContext: "missing" });
  const group = screen.getByRole("group", { name: "Context selection" });
  expect(getComputedStyle(group).alignItems).toBe("flex-start");
  expect(within(group).getByText("Select at least one context.")).toBeTruthy();
  await select("Contexts", "west", true);
  const add = rule("west").getByRole("button", { name: "Add" });
  const row = add.parentElement!;
  expect(getComputedStyle(row).alignItems).toBe("flex-start");
  expect(row.contains(chooser("west"))).toBe(true);
  expect(row.contains(rule("west").getByRole("combobox", { name: "Namespace scope" }))).toBe(true);
  expect(chooser("west").compareDocumentPosition(screen.getByText("Add at least one namespace.")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(grant().disabled).toBe(true);
});

it("submits independent picked rows only after consent to the final choices and expiry", async () => {
  api.mockResolvedValueOnce(reply({ ...idle, availableContexts: ["east", "west", "third"] }));
  await mount();
  await select("Contexts", "west", true);
  expect(rule("west").queryByText("shop")).toBeNull();
  expect(screen.queryByLabelText("Namespaces for third")).toBeNull();
  fireEvent.click(consent());
  expect(grant().disabled).toBe(true);
  api.mockResolvedValueOnce(reply({ error: key }, 403));
  const namespace = chooser("west");
  fireEvent.focus(namespace);
  await screen.findByText(/Suggestions unavailable/);
  expect(document.body.innerHTML).not.toContain(key);
  fireEvent.change(namespace, { target: { value: "remote-only" } });
  fireEvent.blur(namespace);
  fireEvent.click(rule("west").getByRole("button", { name: "Add" }));
  expect(rule("east").queryByText("remote-only")).toBeNull();
  expect(grant().disabled).toBe(true);
  fireEvent.click(consent());
  await select("Expiry", "4 hours");
  expect(grant().disabled).toBe(true);
  fireEvent.click(consent());
  api.mockResolvedValueOnce(reply({}, 409)).mockResolvedValueOnce(reply(active()));
  fireEvent.click(grant());
  await screen.findByText("east: shop");
  expect(body(2)).toEqual({ allContexts: false, rules: [...narrow.rules, { context: "west", allNamespaces: false, namespaces: ["remote-only"] }], durationMinutes: 240 });
  expect(api.mock.calls[3][1]?.method).toBe("GET");
  expect(screen.queryByText("Copy credential")).toBeNull();
});

it("uses explicit mixed rules for All, persists only by opt-in and reports actual grants", async () => {
  api.mockResolvedValueOnce(reply({ ...idle, persistenceAvailable: true }));
  await mount();
  const keep = screen.getByRole<HTMLInputElement>("checkbox", { name: "Keep after restart" });
  expect(keep.checked).toBe(false);
  await select("Context scope", "All");
  expect(chooser("west")).toBeTruthy();
  expect(api).toHaveBeenCalledTimes(1);
  fireEvent.click(consent());
  expect(grant().disabled).toBe(true);
  fireEvent.mouseDown(rule("west").getByRole("combobox", { name: "Namespace scope" }));
  fireEvent.click(screen.getByRole("option", { name: "All" }));
  await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
  fireEvent.click(consent());
  fireEvent.click(keep);
  expect(grant().disabled).toBe(true);
  fireEvent.click(consent());
  const scope = { allContexts: true, persistent: true, rules: [...narrow.rules, { context: "west", allNamespaces: true, namespaces: [] }] };
  api.mockResolvedValueOnce(reply({ ...active(), availableContexts: ["east", "west", "new"], grants: [{ ...active().grants[0], ...scope }], key }));
  fireEvent.click(grant());
  await screen.findByText("Kept after restart");
  fireEvent.click(button("Done"));
  expect(screen.queryByText("west: All namespaces")).toBeNull();
  fireEvent.click(button("Details"));
  expect(screen.getByText("east: shop")).toBeTruthy();
  expect(screen.getByText("west: All namespaces")).toBeTruthy();
  expect(screen.queryByText(/new: /)).toBeNull();
  expect(body(1)).toEqual({ ...scope, durationMinutes: 15 });
});

it("requires consent after the all namespaces shortcut and never exposes server errors", async () => {
  await mount();
  expect(screen.queryByLabelText("Keep after restart")).toBeNull();
  await select("Context scope", "All");
  fireEvent.click(consent());
  fireEvent.click(button("Use all namespaces for listed contexts"));
  expect(grant().disabled).toBe(true);
  fireEvent.click(consent());
  api.mockResolvedValueOnce(reply({ error: key }, 403));
  fireEvent.click(grant());
  await screen.findByText(/Could not confirm/);
  expect(document.body.innerHTML).not.toContain(key);
  expect(body(1)).toEqual({ allContexts: true, durationMinutes: 15,
    rules: idle.availableContexts.map(context => ({ context, allNamespaces: true, namespaces: [] })) });
});

it("only loads on open, ignores late replies and commits suggestions to their own context", async () => {
  await mount();
  await select("Context scope", "All");
  expect(api).toHaveBeenCalledTimes(1);
  let finish!: (response: Response) => void;
  api.mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce(suggestions("west", ["remote"], true));
  fireEvent.focus(chooser("east"));
  fireEvent.blur(chooser("east"));
  fireEvent.focus(chooser("west"));
  await screen.findByText(/Suggestions are truncated/);
  for (const [index, context] of idle.availableContexts.entries()) {
    expect(api.mock.calls[index + 1]).toEqual(["/api/mcp/namespaces", expect.objectContaining({ method: "GET",
      headers: { Authorization: `Bearer ${props.token}`, "X-Kview-Context": context } })]);
  }
  expect(api.mock.calls[1][1]?.signal?.aborted).toBe(true);
  await act(async () => finish(suggestions("east", ["east-only"])));
  expect(screen.queryByText("east-only")).toBeNull();
  fireEvent.click(screen.getByRole("option", { name: "remote" }));
  expect(rule("west").getByText("remote")).toBeTruthy();
  expect(rule("east").queryByText("remote")).toBeNull();
  await select("Context scope", "Selected");
  expect(screen.queryByRole("group", { name: "Rule for west" })).toBeNull();
  api.mockResolvedValueOnce(reply({ ...active(), key }));
  fireEvent.click(grant());
  await screen.findByText("Session only");
  expect(body(3)).toEqual({ ...narrow, durationMinutes: 15 });
});

it("aborts and ignores a late grant from a previous authentication identity", async () => {
  const view = await mount();
  let finish!: (response: Response) => void;
  api.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  fireEvent.click(grant());
  view.rerender(<McpSettings {...props} token="replacement" />);
  await screen.findByText("New grant");
  expect(api.mock.calls[1][1]?.signal?.aborted).toBe(true);
  await act(async () => finish(reply({ ...active(), key })));
  expect(screen.queryByText("Reveal")).toBeNull();
  expect(button("New grant").disabled).toBe(false);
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
  expect(button("New grant").disabled).toBe(false);
});

it("discards cancelled drafts without issuing access and disables creation at capacity", async () => {
  await mount();
  fireEvent.change(screen.getByLabelText("Grant name (optional)"), { target: { value: "discard me" } });
  fireEvent.click(button("Cancel"));
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(button("New grant"));
  expect(screen.queryByDisplayValue("discard me")).toBeNull();
  expect(api).toHaveBeenCalledTimes(1);
  api.mockResolvedValueOnce(reply({ ...active(), limit: 1, key }));
  fireEvent.click(grant());
  fireEvent.click(await screen.findByText("Done"));
  expect(button("New grant").disabled).toBe(true);
  expect(screen.getByText(/Grant limit reached/)).toBeTruthy();
  fireEvent.click(button("Revoke"));
  fireEvent.click(button("Cancel"));
  expect(api).toHaveBeenCalledTimes(2);
});
