// @vitest-environment jsdom
import React from "react";
import { readFileSync } from "node:fs";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { UserSettingsProvider } from "../../settingsContext";
import YamlEditDialog from "./YamlEditDialog";

afterEach(() => { cleanup(); localStorage.clear(); });

it("themes the portaled dialog but not the synchronized textarea, gutter or highlight", async () => {
  const css = readFileSync("src/styles/theme.css", "utf8");
  const page = render(<UserSettingsProvider><style>{css}</style><YamlEditDialog open onClose={() => {}} token="fixture"
    target={{ kind: "ConfigMap", group: "", resource: "configmaps", apiVersion: "v1", name: "fixture" }}
    initialYaml={"kind: ConfigMap\nmetadata:\n  name: fixture"} /></UserSettingsProvider>);
  const editor = await screen.findByRole("textbox", { name: "Patch YAML" });
  const rules = Array.from(page.container.querySelector("style")!.sheet!.cssRules) as CSSStyleRule[];
  const reset = rules.find(rule => rule.style?.getPropertyValue("scrollbar-color") === "auto")!;
  const content = editor.closest(".MuiDialogContent-root")!;
  expect(page.container.contains(content)).toBe(false);
  expect(content.closest(reset.selectorText)).toBeNull();
  const frame = editor.parentElement!;
  expect(frame.matches(reset.selectorText)).toBe(true);
  const [gutter, highlight] = frame.querySelectorAll<HTMLElement>(':scope > [aria-hidden="true"]');
  expect(highlight.closest(reset.selectorText)).toBe(frame);
  await act(async () => { editor.scrollTop = 42; editor.scrollLeft = 17; fireEvent.scroll(editor); });
  expect([gutter.scrollTop, highlight.scrollTop, highlight.scrollLeft]).toEqual([42, 42, 17]);
});
