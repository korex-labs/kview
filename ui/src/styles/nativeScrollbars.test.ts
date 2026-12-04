// @vitest-environment jsdom

import { afterEach, expect, it } from "vitest";
import { readFileSync } from "node:fs";
const themeCss = readFileSync("src/styles/theme.css", "utf8");

let style: HTMLStyleElement;
let fixture: HTMLDivElement;
afterEach(() => { style?.remove(); fixture?.remove(); });

it("themes ordinary document and portal scrollers, with theme contrast, native width and forced-color/fallback guards", () => {
  style = document.createElement("style");
  style.textContent = themeCss;
  document.head.append(style);
  const rules = Array.from(style.sheet!.cssRules);
  const rule = (selector: string) => rules.find((entry) => (entry as CSSStyleRule).selectorText === selector) as CSSStyleRule;
  const optIn = rule(".kview-native-scrollbar");
  expect(optIn.style.getPropertyValue("scrollbar-width")).toBe("auto");
  expect(optIn.style.getPropertyValue("scrollbar-color")).toBe("var(--scrollbar-thumb) var(--scrollbar-track)");
  expect(rule(".kview-native-scrollbar:hover").style.getPropertyValue("scrollbar-color")).toBe("var(--scrollbar-thumb-hover) var(--scrollbar-track)");
  const normal = rules.find(entry => entry.cssText.startsWith("@media (forced-colors: none)")) as CSSMediaRule;
  const documentRule = normal.cssRules[0] as CSSStyleRule;
  expect(documentRule.selectorText).toBe("html");
  expect(Array.from(documentRule.style)).toEqual(["scrollbar-color"]);
  expect(documentRule.style.getPropertyValue("scrollbar-color")).toBe(optIn.style.getPropertyValue("scrollbar-color"));
  const reset = rules.find(entry => (entry as CSSStyleRule).style?.getPropertyValue("scrollbar-color") === "auto") as CSSStyleRule;
  expect(Array.from(reset.style)).toEqual(["scrollbar-color"]);
  // CSSOM + matching: jsdom cannot compute the two-color grammar reliably.
  fixture = document.createElement("div");
  fixture.innerHTML = `<main><aside></aside><div class="kview-native-scrollbar"><pre></pre></div></main>
    <div class="MuiDialog-paper"><section class="MuiDialogContent-root"><pre></pre></section></div>
    <div class="MuiPopover-paper"><ul class="MuiAutocomplete-listbox"></ul></div>
    <div data-native><div aria-hidden="true"><pre></pre></div><textarea></textarea></div>
    <div data-native class="xterm"><div class="xterm-viewport"></div></div>
    <div data-native class="react-flow"></div><div data-native class="MuiTabs-hideScrollbar"></div>
    <div data-native class="MuiDataGrid-root"><div class="MuiDataGrid-virtualScroller"></div>
      <div class="MuiDataGrid-scrollbar kview-native-scrollbar"></div></div>`;
  document.body.append(fixture);
  for (const boundary of fixture.querySelectorAll("[data-native], textarea")) {
    expect(boundary.matches(reset.selectorText)).toBe(true);
  }
  for (const owner of fixture.querySelectorAll("main, aside, main pre, .MuiDialogContent-root pre, .MuiAutocomplete-listbox")) {
    expect(owner.closest(reset.selectorText)).toBeNull();
    expect(owner.closest(documentRule.selectorText)).toBe(document.documentElement);
  }
  expect(fixture.querySelector(".MuiDataGrid-scrollbar")!.matches(optIn.selectorText)).toBe(true);
  expect(Array.from(optIn.style)).toEqual(["scrollbar-width", "scrollbar-color"]);
  for (const selector of [":root", '[data-theme="dark"]']) {
    const tokens = rule(selector).style;
    const luminance = (hex: string) => {
      const rgb = hex.trim().slice(1).match(/../g)!.map(value => parseInt(value, 16) / 255)
        .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
      return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
    };
    const track = luminance(tokens.getPropertyValue("--scrollbar-track"));
    for (const name of ["--scrollbar-thumb", "--scrollbar-thumb-hover"]) {
      const thumb = luminance(tokens.getPropertyValue(name));
      // Token contrast only, not an OS/browser pixel or visibility assertion.
      expect((Math.max(track, thumb) + 0.05) / (Math.min(track, thumb) + 0.05)).toBeGreaterThanOrEqual(3);
    }
  }
  const fallback = rules.find(entry => entry.cssText.startsWith("@supports not (scrollbar-color: auto)")) as CSSSupportsRule;
  expect(fallback).toBeTruthy();
  expect(fallback.cssRules[0].cssText).toContain("@media (forced-colors: none)");
  expect(fallback.cssText).not.toMatch(/(?:width|height|display|overflow):/);
  const forced = rules.find(entry => entry.cssText.startsWith("@media (forced-colors: active)")) as CSSMediaRule;
  expect(forced.cssRules[0].cssText).toContain("scrollbar-color: auto");
  expect(forced.cssRules[0].cssText).toContain(".kview-native-scrollbar:hover");
});
