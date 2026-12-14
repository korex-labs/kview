// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import DataKeyLabel from "./DataKeyLabel";

it("wraps unbroken key names and distinguishes an empty value from an unknown size", () => {
  const name = "a".repeat(180);
  const view = render(<DataKeyLabel name={name} type="binaryData" sizeBytes={0} />);
  expect(getComputedStyle(screen.getByText(name)).overflowWrap).toBe("anywhere");
  expect(screen.getByText("binaryData")).toBeTruthy();
  expect(screen.getByText("0 B")).toBeTruthy();
  view.rerender(<DataKeyLabel name="example" />);
  expect(view.container.textContent).toBe("example");
  view.unmount();
});
