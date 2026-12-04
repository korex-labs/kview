import { expect, it } from "vitest";
import { namespacePopupWidth } from "./namespacePopupWidth";

it("uses the longest option, not the available desktop width or the number of options", () => {
  const width = (names: string[]) => namespacePopupWidth(names, "sans-serif", 76, 220);
  expect(width(["team"])).toBe(220);
  const long = "synthetic-long-namespace-for-width-testing";
  expect(width([long])).toBeGreaterThan(220);
  expect(width([long])).toBeLessThan(600);
  expect(width([long, ...Array(100).fill("dev")])).toBe(width([long]));
});
