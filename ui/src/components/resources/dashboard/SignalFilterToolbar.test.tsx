// @vitest-environment jsdom
import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { DashboardSignalFilter } from "../../../types/api";
import SignalFilterToolbar from "./SignalFilterToolbar";

const longNamespace = "synthetic-namespace-with-a-long-name-for-layout-verification";
const filters: DashboardSignalFilter[] = [
  { id: "top", label: "Top priority", count: 20, category: "priority" },
  { id: "derived", label: "All derived", count: 3, category: "derived" },
  { id: "high", label: "High severity", count: 42, category: "severity", severity: "high" },
  { id: "medium", label: "Medium severity", count: 2, category: "severity", severity: "medium" },
  { id: "low", label: "Low severity", count: 0, category: "severity", severity: "low" },
  ...["namespace", "namespace_recent", "namespace_favourite"].map(category =>
    ({ id: "namespace:apps", label: "apps", count: 12, category, severity: "medium" })),
  { id: `namespace:${longNamespace}`, label: longNamespace, count: 12345, category: "namespace" },
  ...["namespace_recent", "namespace_favourite"].map(category =>
    ({ id: `${category}:all`, label: "All", count: 15, category })),
  ...Array.from({ length: 10 }, (_, i) => ({ id: `kind:K${i}`, label: `K${i}`, count: 12, category: "kind" })),
  { id: "acknowledged", label: "Acknowledged", count: 0, category: "acknowledgement" },
  { id: "tag:green", label: "Green", count: 0, category: "tag", color: "#34ab78" },
];
function mount(combined: boolean, initial = ["top"]) {
  const onSelect = vi.fn();
  const onQuery = vi.fn();
  function Harness() {
    const [selected, setSelected] = useState(initial);
    return <SignalFilterToolbar filters={filters} selected={selected} combined={combined} labelFor={id => id}
      onSelect={id => { onSelect(id); setSelected(current => combined && current.includes(id)
        ? current.filter(value => value !== id) : combined ? [...current, id] : [id]); }} query="" onQuery={onQuery} />;
  }
  render(<Harness />);
  return { onSelect, onQuery };
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("searches beyond the rendered namespace window and allows an uncapped reset", () => {
  const onSelect = vi.fn();
  const namespaces = Array.from({ length: 110 }, (_, index) => ({ id: `namespace:ns-${index}`, label: `ns-${index}`, count: 1, category: "namespace" }));
  render(<SignalFilterToolbar filters={[...namespaces, { id: "namespace:load-test", label: "load-test", count: 2, category: "namespace" },
    { id: "all", label: "All", category: "priority", count: 0 }, ...filters]} selected={["derived"]} combined labelFor={id => id} onSelect={onSelect} query="" onQuery={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: /Priority .*source/ }));
  fireEvent.click(screen.getByText("All"));
  expect(onSelect).toHaveBeenCalledWith("all");
  fireEvent.click(screen.getByRole("button", { name: "Namespace" }));
  expect(screen.queryByText("load-test")).toBeNull();
  fireEvent.change(screen.getByLabelText("Search namespace"), { target: { value: "TEST" } });
  fireEvent.click(screen.getByText("load-test"));
  expect(onSelect).toHaveBeenLastCalledWith("namespace:load-test");
});

it("aligns search, source, severity and facet triggers on equal responsive tracks", () => {
  mount(true);
  const toolbar = screen.getByRole("group", { name: "Signal filters" });
  expect(getComputedStyle(toolbar).gridTemplateColumns).toContain("auto-fit");
  const field = within(toolbar).getByLabelText("Search signals").closest(".MuiInputBase-root")!;
  for (const control of [field, ...within(toolbar).getAllByRole("button")]) {
    expect(getComputedStyle(control).height).toBe("40px");
  }
});

it("uses one canonical namespace choice while preserving both All IDs and live multi-selection", () => {
  const { onSelect } = mount(true);
  fireEvent.click(screen.getByRole("button", { name: "Namespace" }));
  const dialog = within(screen.getByRole("dialog", { name: "Namespace" }));
  const apps = dialog.getByRole("button", { name: /Namespaces with signals · Recent · Favourites: apps, 12/ });
  expect(dialog.getAllByRole("button")).toHaveLength(4);
  expect(dialog.queryByText(/Namespaces with signals/)).toBeNull();
  expect(apps.querySelector(".MuiChip-root")).toBeNull();
  expect(within(apps).getByTitle("Favourite namespace")).toBeTruthy();
  expect(within(apps).getByTitle("Recent namespace")).toBeTruthy();
  const name = dialog.getByText(longNamespace);
  expect(getComputedStyle(name).overflowWrap).toBe("anywhere");
  expect(getComputedStyle(dialog.getByText("12345")).flexShrink).toBe("0");
  fireEvent.click(apps);
  expect(apps.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(dialog.getByRole("button", { name: "Recent: All, 15" }));
  fireEvent.click(dialog.getByRole("button", { name: "Favourites: All, 15" }));
  fireEvent.click(apps);
  expect(onSelect.mock.calls.flat()).toEqual(["namespace:apps", "namespace_recent:all", "namespace_favourite:all", "namespace:apps"]);
});

it("searches large menus locally and closes after single selection", async () => {
  const { onSelect, onQuery } = mount(false);
  fireEvent.click(screen.getByRole("button", { name: "Kind" }));
  fireEvent.change(screen.getByLabelText("Search kind"), { target: { value: "K9" } });
  expect(screen.queryByRole("button", { name: "Kind: K1, 12" })).toBeNull();
  expect(onQuery).not.toHaveBeenCalled();
  expect(onSelect).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Kind: K9, 12" }));
  expect(onSelect).toHaveBeenCalledWith("kind:K9");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.getByRole("button", { name: "Kind: K9" })).toBeTruthy();
});

it.each([false, true])("omits an empty More filters chooser (combined=%s)", combined => {
  mount(combined);
  expect(screen.queryByRole("button", { name: "More filters" })).toBeNull();
});

it.each([false, true])("keeps a selected zero removable and hides other zeros (combined=%s)", combined => {
  const { onSelect } = mount(combined, ["acknowledged"]);
  fireEvent.click(screen.getByRole("button", { name: "More filters: Acknowledged" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.queryByRole("button", { name: /Green/ })).toBeNull();
  fireEvent.click(dialog.getByRole("button", { name: /Acknowledged, 0/ }));
  expect(onSelect).toHaveBeenCalledWith(combined ? "acknowledged" : "all");
  expect(screen.queryByRole("button", { name: /^More filters/ })).toBeNull();
});

it("keeps stale namespace choices unavailable until matching counts arrive", () => {
  const props = { filters, selected: ["namespace:apps"], combined: true, labelFor: String, onSelect: vi.fn(), query: "", onQuery: vi.fn() };
  const view = render(<SignalFilterToolbar {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "Namespace: apps" }));
  view.rerender(<SignalFilterToolbar {...props} facetsStale />);
  const dialog = within(screen.getByRole("dialog"));
  const stale = dialog.getByRole("button", { name: new RegExp(longNamespace) }) as HTMLButtonElement;
  expect(stale.disabled).toBe(true);
  fireEvent.click(stale);
  expect(props.onSelect).not.toHaveBeenCalled();
  expect(dialog.queryByText("12345")).toBeNull();
  expect((dialog.getByRole("button", { name: /: apps$/ }) as HTMLButtonElement).disabled).toBe(false);
  view.rerender(<SignalFilterToolbar {...props} filters={filters.filter(f => f.id !== `namespace:${longNamespace}`)} />);
  expect(dialog.queryByRole("button", { name: new RegExp(longNamespace) })).toBeNull();
  expect(dialog.getByRole("button", { name: /apps, 12/ })).toBeTruthy();
});

it("keeps severity counts and the hidden-group selection summary on narrow screens", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  // The standalone test does not mount the application's CSS token provider.
  const palette = { error: "#ee0000", warning: "#ffaa00", default: "#777777" } as const;
  const sheet = document.createElement("style");
  sheet.textContent = `:root { ${Object.entries(palette).map(([key, value]) => `--chip-${key}-fg: ${value};`).join(" ")} }`;
  document.head.append(sheet);
  const { onSelect } = mount(true, ["kind:K1", "tag:green"]);
  for (const [name, color] of [["High severity: 42", "error"], ["Medium severity: 2", "warning"], ["Low severity: 0", "default"]]) {
    const chip = screen.getByRole("button", { name }).querySelector(".MuiChip-root")!;
    expect(getComputedStyle(chip).getPropertyValue("--scoped-chip-fg").trim()).toBe(palette[color as keyof typeof palette]);
  }
  fireEvent.click(screen.getByRole("button", { name: "Filters: K1 +1" }));
  expect(screen.queryByRole("button", { name: /Acknowledged, 0/ })).toBeNull();
  fireEvent.change(screen.getByLabelText("Search filters"), { target: { value: "Favourites" } });
  expect(screen.getByText("Namespace", { selector: "span" })).toBeTruthy();
  expect(screen.getByRole("button", { name: /: apps, 12/ })).toBeTruthy();
  expect(screen.queryByText(/Namespaces with signals/)).toBeNull();
  fireEvent.change(screen.getByLabelText("Search filters"), { target: { value: "" } });
  const tag = screen.getByRole("button", { name: "Tags: Green, 0" });
  expect(tag.getAttribute("aria-pressed")).toBe("true");
  expect(tag.querySelector(".MuiChip-root")).toBeNull();
  expect(getComputedStyle(within(tag).getByTitle("Tags").parentElement!).color).toBe("rgb(52, 171, 120)");
  expect(getComputedStyle(within(tag).getByText("0")).flexShrink).toBe("0");
  fireEvent.click(tag);
  expect(onSelect).toHaveBeenCalledWith("tag:green");
});
