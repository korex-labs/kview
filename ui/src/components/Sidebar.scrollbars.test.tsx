// @vitest-environment jsdom
import React from "react";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import Sidebar from "./Sidebar";

afterEach(cleanup);

it("keeps the existing navigation scroll owner and selection", () => {
  const onSelectSection = vi.fn();
  const { container } = render(<Sidebar contexts={[]} activeContext="" onSelectContext={vi.fn()}
    namespaces={[]} namespace="" onSelectNamespace={vi.fn()} nsLimited={false}
    favourites={[]} onToggleFavourite={vi.fn()} onToggleGroup={vi.fn()}
    section="pods" onSelectSection={onSelectSection} />);
  const owners = container.querySelectorAll(".kview-native-scrollbar");
  expect(owners).toHaveLength(1);
  const owner = owners[0];
  expect(getComputedStyle(owner).overflowY).toBe("auto");
  expect(owner.contains(screen.getByTestId("nav-pods"))).toBe(true);
  expect(owner.contains(screen.getByLabelText("Context"))).toBe(false);
  expect(owner.closest(".MuiDrawer-paper")?.classList.contains("kview-native-scrollbar")).toBe(false);
  fireEvent.click(screen.getByTestId("nav-services"));
  expect(onSelectSection).toHaveBeenCalledWith("services");
});
