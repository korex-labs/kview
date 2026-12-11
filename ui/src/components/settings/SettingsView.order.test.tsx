// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { addOperatorProfile, defaultKeyboardSettings, defaultUserSettings, loadUserSettings, newSmartFilterRule, saveUserSettings } from "../../settings";
import { UserSettingsProvider } from "../../settingsContext";
import KeyboardProvider from "../../keyboard/KeyboardProvider";
import SettingsView from "./SettingsView";

vi.mock("../../api", () => ({ apiGetWithContext: vi.fn(async () => ({ items: [
  { type: "a", label: "Visible A", defaultPriority: 0 },
  { type: "b", label: "Hidden B", defaultPriority: 50 },
  { type: "c", label: "Visible C", defaultPriority: 100 },
].map(item => ({ ...item, defaultEnabled: true, defaultSeverity: "low" })) })) }));

const ids = ["a", "b", "c"];
function fixture() {
  const initial = defaultUserSettings();
  initial.smartFilters.rules = ids.map(id => ({ ...newSmartFilterRule(), id, pattern: `^${id}`, display: id }));
  initial.resourceTags.definitions = ids.map(id => ({ id, name: `Tag ${id}`, color: "#123456" }));
  initial.resourceTags.autoTagRules = ids.map(id => ({ id, enabled: true, tagIds: [id], context: "", resources: [], source: "label", key: "team", pattern: id, flags: "" }));
  initial.resourceMacros.definitions = ids.map(id => ({ id, enabled: true, macroName: id.toUpperCase(), value: id,
    scope: { scope: "global", context: "", namespace: "", node: "", resource: "", name: "" } }));
  initial.resourceMacros.extractors = ids.map(id => ({ id, enabled: true, macroName: id.toUpperCase(), resources: [], source: "name", key: "", pattern: id, flags: "", valueTemplate: "$1", transform: "none" }));
  initial.dynamicLinks.definitions = ids.map(id => ({ id, enabled: true, label: `Link ${id}`, urlTemplate: `https://example.test/${id}` }));
  return initial;
}
function mount(initial = fixture()) {
  saveUserSettings(initial);
  render(<UserSettingsProvider><KeyboardProvider settingsOpen keyboardSettings={defaultKeyboardSettings()}
    onSelectSection={vi.fn()} onOpenSettings={vi.fn()} onFocusGlobalSearch={vi.fn()}>
    <SettingsView token="test" activeContext="fixture" contexts={[{ name: "fixture" }]} activeNamespace="default" namespaces={["default"]}
      setAppState={vi.fn()} appState={{ v: 1, favouriteNamespacesByContext: {} }} onClose={vi.fn()} />
  </KeyboardProvider></UserSettingsProvider>);
}
afterEach(() => { cleanup(); localStorage.clear(); });

function moveTo(title: string, position: number) {
  fireEvent.click(handle(title));
  fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: `Position ${position}` }));
}

const cases = [
  { section: "smartFilters", tab: "", title: (id: string) => `^${id} → ${id}`, list: (s: Settings) => s.smartFilters.rules },
  { section: "resourceTags", tab: "", title: (id: string) => `Tag ${id}`, list: (s: Settings) => s.resourceTags.definitions },
  { section: "resourceTags", tab: "Auto-Tagging", title: (id: string) => `Tag ${id} · label:team · ${id}`, list: (s: Settings) => s.resourceTags.autoTagRules },
  { section: "linksMacros", tab: "", title: macroTitle, list: (s: Settings) => s.resourceMacros.definitions },
  { section: "linksMacros", tab: "Extracted Macros", title: macroTitle, list: (s: Settings) => s.resourceMacros.extractors },
  { section: "linksMacros", tab: "Dynamic Links", title: (id: string) => `Link ${id}`, list: (s: Settings) => s.dynamicLinks.definitions },
];
type Settings = ReturnType<typeof defaultUserSettings>;
function macroTitle(id: string) { return `$${id.toUpperCase()}`; }
function handle(title: string) { return screen.getByLabelText(`Move ${title}`, { selector: "button" }); }
function nav(section: string) { fireEvent.click(screen.getByTestId(`settings-nav-${section}`)); }

it.each(cases)("moves and removes the identified card: $section / $tab", ({ section, tab, title, list }) => {
  mount(); nav(section);
  if (tab) fireEvent.click(screen.getByRole("tab", { name: tab }));
  const [a, b, c] = list(loadUserSettings());
  moveTo(title("a"), 3);
  expect(list(loadUserSettings())).toEqual([b, c, a]);
  expect(screen.queryByRole("button", { name: /Move .* (up|down)$/ })).toBeNull();
  fireEvent.click(screen.getByLabelText(`Remove ${title("b")}`, { selector: "button" }));
  expect(list(loadUserSettings())).toEqual([c, a]);
  if (section === "resourceTags" && !tab) {
    expect(loadUserSettings().resourceTags.autoTagRules.map(rule => rule.id)).toEqual(["a", "c"]);
    fireEvent.change(screen.getByDisplayValue("Tag a"), { target: { value: "Edited" } });
    expect(handle("Edited")).toBeTruthy();
  }
});

it("uses profile names without offering to reorder profiles", () => {
  mount(addOperatorProfile(addOperatorProfile(fixture(), { name: "First" }), { name: "Second" }));
  nav("profiles");
  for (const name of ["First", "Second"]) {
    expect(screen.getByText(name)).toBeTruthy();
    expect(screen.queryByLabelText(`Move ${name}`)).toBeNull();
  }
});

it.each(["global", "context"] as const)("persists filtered signal moves in %s scope without losing other overrides", async scope => {
  const initial = fixture();
  initial.dataplane.global.signals.overrides = { b: { enabled: false } };
  initial.dataplane.contextOverrides = { other: { signals: { overrides: { a: { priority: 12 } } } }, fixture: { signals: { overrides: { c: { severity: "high" } } } } };
  mount(initial); nav("dataplane");
  if (scope === "context") fireEvent.click(screen.getByRole("button", { name: "This context" }));
  fireEvent.click(screen.getByRole("tab", { name: "Signals" }));
  await screen.findByLabelText("Move Visible A");
  const filter = screen.getByRole("textbox", { name: /^Filter signals/ });
  fireEvent.change(filter, { target: { value: "visible" } });
  expect(screen.queryByLabelText("Move Hidden B")).toBeNull();
  moveTo("Visible C", 1);
  fireEvent.change(filter, { target: { value: "" } });
  expect(screen.getAllByRole("button", { name: /^Move / }).map(el => el.getAttribute("aria-label"))).toEqual(["Move Visible C", "Move Visible A", "Move Hidden B"]);
  const dp = loadUserSettings().dataplane;
  expect(dp.contextOverrides.other).toEqual(initial.dataplane.contextOverrides.other);
  expect(dp.global.signals.overrides.b.enabled).toBe(false);
  expect(dp.contextOverrides.fixture.signals?.overrides?.c.severity).toBe("high");
  const edited = scope === "global" ? dp.global.signals.overrides : dp.contextOverrides.fixture.signals!.overrides!;
  expect(edited.c.priority).toBe(0);
  expect(edited.a.priority).toBe(1);
  if (scope === "context") expect(dp.global.signals.overrides).toEqual(initial.dataplane.global.signals.overrides);
  else expect(dp.contextOverrides.fixture).toEqual(initial.dataplane.contextOverrides.fixture);
});
