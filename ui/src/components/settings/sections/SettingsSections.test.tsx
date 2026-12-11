// @vitest-environment jsdom

import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  defaultUserSettings,
  newCustomActionDefinition,
  newCustomCommandDefinition,
  type KviewUserSettingsV2,
} from "../../../settings";
import CustomActionsSettingsSection from "./CustomActionsSettingsSection";
import PodToolsSettingsSection from "./PodToolsSettingsSection";

const invalidRegexSource = String.fromCharCode(91);

function command(id: string, name: string, containerPattern = "") {
  return { ...newCustomCommandDefinition(), id, name, command: "echo test", containerPattern };
}

function action(id: string, name: string, containerPattern = "") {
  return { ...newCustomActionDefinition(), id, name, containerPattern };
}

function Harness({
  initial,
  section,
}: {
  initial: KviewUserSettingsV2;
  section: "commands" | "actions";
}) {
  const [settings, setSettings] = React.useState(initial);
  return section === "commands" ? (
    <PodToolsSettingsSection settings={settings} setSettings={setSettings} />
  ) : (
    <CustomActionsSettingsSection settings={settings} setSettings={setSettings} />
  );
}

function inputValues(label: string): string[] {
  return screen.getAllByRole("textbox", { name: new RegExp(`^${label}`) }).map((element) =>
    (element as HTMLInputElement).value
  );
}

function errorMessage(work: () => void, fallback: string): string {
  try {
    work();
    return "";
  } catch (error) {
    return (error as Error).message || fallback;
  }
}

afterEach(cleanup);

it.each([
  ["commands", "Add command", ["Command"], ["Name", "Workdir", "Container pattern"]],
  ["actions", "Add action", ["Env key", "Value"], ["Name", "Container pattern"]],
] as const)("shows Required on initial and cleared %s fields", (section, title, labels, optional) => {
  render(<Harness initial={defaultUserSettings()} section={section} />);
  fireEvent.click(screen.getByRole("button", { name: title }));
  const dialog = within(screen.getByRole("dialog", { name: title }));
  const field = (label: string) => dialog.getByRole("textbox", { name: new RegExp(`^${label}`) }) as HTMLInputElement;
  const add = dialog.getByRole("button", { name: "Add" }) as HTMLButtonElement;
  for (const label of optional) {
    expect(field(label).value).toBe("");
    expect(field(label).getAttribute("aria-invalid")).toBe("false");
  }
  expect(dialog.getAllByText("Required")).toHaveLength(labels.length);
  expect(add.disabled).toBe(true);
  for (const label of labels) {
    const input = field(label);
    expect(input.value).toBe("");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    fireEvent.change(input, { target: { value: "sample" } });
    expect(input.getAttribute("aria-invalid")).toBe("false");
    fireEvent.change(input, { target: { value: "" } });
    expect(input.getAttribute("aria-invalid")).toBe("true");
    fireEvent.change(input, { target: { value: "sample" } });
  }
  expect(dialog.queryByText("Required")).toBeNull();
  expect(add.disabled).toBe(false);
});

it("distinguishes missing patch JSON from malformed JSON in the action draft", () => {
  render(<Harness initial={defaultUserSettings()} section="actions" />);
  fireEvent.click(screen.getByRole("button", { name: "Add action" }));
  const dialog = within(screen.getByRole("dialog", { name: "Add action" }));
  fireEvent.mouseDown(dialog.getByRole("combobox", { name: "Action" }));
  fireEvent.click(screen.getByRole("option", { name: "Patch" }));
  const body = dialog.getByRole("textbox", { name: /^Patch body JSON/ }) as HTMLTextAreaElement;
  expect(body.value).toBe("");
  expect(dialog.getByText("Required")).toBeTruthy();
  fireEvent.change(body, { target: { value: "{" } });
  expect(dialog.queryByText("Required")).toBeNull();
  expect(body.getAttribute("aria-invalid")).toBe("true");
  fireEvent.change(body, { target: { value: "{}" } });
  expect(body.getAttribute("aria-invalid")).toBe("false");
  fireEvent.change(body, { target: { value: "" } });
  expect(dialog.getByText("Required")).toBeTruthy();
});

describe("PodToolsSettingsSection", () => {
  it("adds, reorders, and removes commands", () => {
    const settings = defaultUserSettings();
    settings.customCommands.commands = [command("first", "First"), command("second", "Second"), command("third", "Third")];
    render(<Harness initial={settings} section="commands" />);

    fireEvent.click(screen.getByRole("button", { name: "Move Third" }));
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Position 1" }));
    expect(inputValues("Name")).toEqual(["Third", "First", "Second"]);

    const opener = screen.getByRole("button", { name: "Add command" });
    opener.focus();
    fireEvent.click(opener);
    const draft = within(screen.getByRole("dialog", { name: "Add command" }));
    fireEvent.change(draft.getByRole("textbox", { name: /^Name/ }), { target: { value: "Discard me" } });
    fireEvent.keyDown(draft.getByRole("button", { name: "Cancel" }), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
    expect(inputValues("Name")).toEqual(["Third", "First", "Second"]);
    fireEvent.click(opener);
    expect((screen.getByRole("button", { name: "Add" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByRole("textbox", { name: /^Command/ }), { target: { value: "echo sample" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(inputValues("Name")).toEqual(["Third", "First", "Second", ""]);

    fireEvent.click(screen.getByRole("button", { name: "Remove command 2" }));
    expect(inputValues("Name")).toEqual(["Third", "Second", ""]);
  }, 30_000);

  it("preserves the command regex validation message", () => {
    const settings = defaultUserSettings();
    settings.customCommands.commands = [command("invalid", "Invalid", invalidRegexSource)];
    render(<Harness initial={settings} section="commands" />);

    expect(screen.getByText(errorMessage(() => new RegExp(invalidRegexSource), "Invalid regex."))).toBeTruthy();
  });
});

describe("CustomActionsSettingsSection", () => {
  it("adds, reorders, and removes actions", () => {
    const settings = defaultUserSettings();
    settings.customActions.actions = [action("first", "First"), action("second", "Second"), action("third", "Third")];
    render(<Harness initial={settings} section="actions" />);

    fireEvent.click(screen.getByRole("button", { name: "Move First" }));
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Position 3" }));
    expect(inputValues("Name")).toEqual(["Second", "Third", "First"]);

    const opener = screen.getByRole("button", { name: "Add action" });
    opener.focus();
    fireEvent.click(opener);
    const draft = within(screen.getByRole("dialog", { name: "Add action" }));
    fireEvent.change(draft.getByRole("textbox", { name: /^Name/ }), { target: { value: "Discard me" } });
    fireEvent.click(draft.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
    expect(inputValues("Name")).toEqual(["Second", "Third", "First"]);
    fireEvent.click(opener);
    fireEvent.change(screen.getByRole("textbox", { name: /^Env key/ }), { target: { value: "MODE" } });
    fireEvent.change(screen.getByRole("textbox", { name: /^Value/ }), { target: { value: "test" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(inputValues("Name")).toEqual(["Second", "Third", "First", ""]);

    fireEvent.click(screen.getByRole("button", { name: "Remove action 1" }));
    expect(inputValues("Name")).toEqual(["Third", "First", ""]);
  });

  it("preserves the action regex validation message", () => {
    const settings = defaultUserSettings();
    settings.customActions.actions = [action("invalid", "Invalid", invalidRegexSource)];
    render(<Harness initial={settings} section="actions" />);

    expect(screen.getByText(errorMessage(() => new RegExp(invalidRegexSource), "Invalid regex."))).toBeTruthy();
  });

  it("preserves required and malformed JSON patch validation messages", () => {
    const settings = defaultUserSettings();
    settings.customActions.actions = [
      { ...action("required", "Required body"), action: "patch", patchBody: "" },
      { ...action("invalid", "Invalid body"), action: "patch", patchBody: "{" },
    ];
    render(<Harness initial={settings} section="actions" />);

    expect(screen.getByText("Required")).toBeTruthy();
    expect(screen.getByText(errorMessage(() => JSON.parse("{"), "Invalid JSON patch body."))).toBeTruthy();
  });
});
