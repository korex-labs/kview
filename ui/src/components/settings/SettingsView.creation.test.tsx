// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { defaultKeyboardSettings, defaultUserSettings, loadUserSettings, saveUserSettings } from "../../settings";
import { UserSettingsProvider } from "../../settingsContext";
import KeyboardProvider from "../../keyboard/KeyboardProvider";
import SettingsView from "./SettingsView";

function mount() {
  const initial = defaultUserSettings();
  initial.resourceTags.definitions = [{ id: "existing", name: "Existing", color: "#123456" }];
  saveUserSettings(initial);
  const onClose = vi.fn();
  render(<UserSettingsProvider>
    <KeyboardProvider settingsOpen keyboardSettings={defaultKeyboardSettings()} onFocusGlobalSearch={vi.fn()} onSelectSection={vi.fn()} onOpenSettings={vi.fn()}>
      <SettingsView token="test" activeContext="fixture" contexts={[{ name: "fixture" }]} activeNamespace="default" namespaces={["default"]}
        setAppState={vi.fn()} appState={{ v: 1, favouriteNamespacesByContext: {} }} onClose={onClose} />
    </KeyboardProvider>
  </UserSettingsProvider>);
  return onClose;
}

afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); });

function expectFieldError(field: HTMLElement, message: string | RegExp) {
  expect(field.getAttribute("aria-invalid")).toBe("true");
  const helper = document.getElementById(field.getAttribute("aria-describedby") ?? "");
  if (typeof message === "string") expect(helper?.textContent).toBe(message);
  else expect(helper?.textContent).toMatch(message);
}

function selectTag(dialog: ReturnType<typeof within>) {
  const tags = dialog.getByRole("combobox", { name: "Tags" });
  expectFieldError(tags, "Required");
  fireEvent.mouseDown(tags);
  fireEvent.click(screen.getByRole("option", { name: "Existing" }));
  fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
}

type Case = {
  required: string[]; section: string; tab?: string; opener: string; title: string; values: [RegExp, string][];
  list: (settings: ReturnType<typeof loadUserSettings>) => readonly unknown[];
  expected: Record<string, unknown>;
};
const cases: Case[] = [
  { required: ["Regex match pattern"], section: "smartFilters", opener: "Add rule", title: "Add smart filter rule", values: [[/^Regex match pattern/, "^work-(.*)"], [/^Display template/, "Work: $1"]],
    list: s => s.smartFilters.rules, expected: { pattern: "^work-(.*)", display: "Work: $1" } },
  { required: ["Tag name"], section: "resourceTags", opener: "Add tag", title: "Add tag", values: [[/^Tag name$/, "Reviewed"]],
    list: s => s.resourceTags.definitions, expected: { name: "Reviewed" } },
  { required: ["Pattern"], section: "resourceTags", tab: "Auto-Tagging", opener: "Add rule", title: "Add auto-tagging rule", values: [[/^Pattern$/, "^team-"]],
    list: s => s.resourceTags.autoTagRules, expected: { pattern: "^team-", context: "fixture", tagIds: ["existing"] } },
  { required: ["Macro", "Value"], section: "linksMacros", opener: "Add macro", title: "Add macro", values: [[/^Macro$/, "site"], [/^Value$/, "https://example.test"]],
    list: s => s.resourceMacros.definitions, expected: { macroName: "SITE", value: "https://example.test" } },
  { required: ["Macro", "Pattern"], section: "linksMacros", tab: "Extracted Macros", opener: "Add extractor", title: "Add extractor", values: [[/^Macro$/, "TEAM"], [/^Pattern$/, "^team-(.*)"]],
    list: s => s.resourceMacros.extractors, expected: { macroName: "TEAM", pattern: "^team-(.*)" } },
  { required: ["Label", "URL template"], section: "linksMacros", tab: "Dynamic Links", opener: "Add link", title: "Add link", values: [[/^Label$/, "Runbook"], [/^URL template$/, "$SITE/docs"]],
    list: s => s.dynamicLinks.definitions, expected: { label: "Runbook", urlTemplate: "$SITE/docs" } },
  { required: ["Profile name"], section: "profiles", opener: "Create profile from current settings", title: "Add profile", values: [[/^Profile name$/, "Night shift"]],
    list: s => s.operatorProfiles.definitions, expected: { name: "Night shift" } },
];

it.each(cases)("$title appends the entered values only on Add", ({required, section, tab, opener, title, values, list, expected}) => {
  mount();
  fireEvent.click(screen.getByTestId(`settings-nav-${section}`));
  if (tab) fireEvent.click(screen.getByRole("tab", { name: tab }));
  const before = loadUserSettings();
  const writes = vi.spyOn(Storage.prototype, "setItem");
  fireEvent.click(screen.getByText(opener, { selector: "button" }));
  const dialog = within(screen.getByRole("dialog", { name: title }));
  const add = dialog.getByRole("button", { name: "Add" }) as HTMLButtonElement;
  expect(add.disabled).toBe(true);
  for (const label of required) {
    const field = dialog.getByRole("textbox", { name: new RegExp(`^${label}(?:$| )`) });
    expect((field as HTMLInputElement).value).toBe("");
    expectFieldError(field, "Required");
  }
  for (const [name, value] of values) {
    const field = dialog.getByRole("textbox", { name });
    if (name.test("Macro") || name.test("URL template")) {
      fireEvent.change(field, { target: { value: "1invalid" } });
      expectFieldError(field, name.test("Macro") ? /macro name/ : /HTTP\(S\)/);
    }
    fireEvent.change(field, { target: { value } });
    expect(field.getAttribute("aria-invalid")).not.toBe("true");
  }
  if (tab === "Extracted Macros") {
    const template = dialog.getByRole("textbox", { name: "Value template" }) as HTMLInputElement;
    expect(template.value).toBe("$1");
    fireEvent.change(template, { target: { value: "   " } });
    expectFieldError(template, "Required");
    expect(add.disabled).toBe(true);
    fireEvent.change(template, { target: { value: "$1" } });
  }
  if (tab === "Auto-Tagging") {
    selectTag(dialog);
    fireEvent.mouseDown(dialog.getByRole("combobox", { name: "Context" }));
    fireEvent.click(screen.getByRole("option", { name: "fixture" }));
  }
  if (tab === "Auto-Tagging" || tab === "Extracted Macros") {
    const key = dialog.getByRole("textbox", { name: "Key" });
    expect(key.getAttribute("aria-invalid")).not.toBe("true");
    fireEvent.mouseDown(dialog.getByRole("combobox", { name: "Source" }));
    fireEvent.click(screen.getByRole("option", { name: "annotation" }));
    expectFieldError(key, "Required");
    expect(add.disabled).toBe(true);
    fireEvent.change(key, { target: { value: "team" } });
  }
  if (section === "smartFilters") {
    fireEvent.mouseDown(dialog.getByRole("combobox", { name: "Resource scope" }));
    fireEvent.click(screen.getByRole("option", { name: "Selected resources" }));
    const resources = dialog.getByRole("combobox", { name: /^Resources/ });
    expectFieldError(resources, "Required");
    expect(add.disabled).toBe(true);
    fireEvent.mouseDown(resources);
    fireEvent.click(screen.getAllByRole("option")[0]);
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
  }
  expect(writes).not.toHaveBeenCalled();
  expect(add.disabled).toBe(false);
  fireEvent.click(add);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(list(loadUserSettings())).toEqual([...list(before), expect.objectContaining(expected)]);
});

it("discards invalid and valid scoped drafts without closing Settings or writing", () => {
  const onClose = mount();
  fireEvent.click(screen.getByTestId("settings-nav-resourceTags"));
  fireEvent.click(screen.getByRole("tab", { name: "Auto-Tagging" }));
  const writes = vi.spyOn(Storage.prototype, "setItem");
  for (const dismiss of ["Cancel", "Escape"]) {
    fireEvent.click(screen.getByText("Add rule", { selector: "button" }));
    const dialog = within(screen.getByRole("dialog"));
    const pattern = dialog.getByRole("textbox", { name: "Pattern" }) as HTMLInputElement;
    expect(pattern.value).toBe("");
    selectTag(dialog);
    fireEvent.change(pattern, { target: { value: "[" } });
    const add = dialog.getByRole("button", { name: "Add" }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    expectFieldError(pattern, /Invalid regular expression/i);
    fireEvent.change(pattern, { target: { value: "^work-" } });
    expect(add.disabled).toBe(false);
    if (dismiss === "Escape") fireEvent.keyDown(pattern, { key: "Escape" });
    else fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  }
  expect(writes).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.click(within(screen.getByTestId("settings-view")).getByRole("button", { name: "Close Settings" }));
  expect(onClose).toHaveBeenCalledTimes(1);
});
