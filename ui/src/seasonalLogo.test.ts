import { expect, it } from "vitest";
import { seasonalLogo } from "./seasonalLogo";

it.each([
  [2026, 12, 14, null], [2026, 12, 15, "christmas"], [2026, 12, 26, "christmas"], [2026, 12, 27, "new-year"],
  [2026, 12, 30, "new-year"], [2026, 12, 31, "new-year"], [2027, 1, 1, "new-year"], [2027, 1, 2, null],
  [2026, 10, 14, null], [2026, 10, 15, "halloween"], [2026, 10, 31, "halloween"], [2026, 11, 1, null],
  [2026, 3, 21, null], [2026, 3, 22, "easter"], [2026, 4, 4, "easter"], [2026, 4, 5, "easter"], [2026, 4, 6, null], [2024, 3, 31, "easter"],
  [2026, 2, 7, null], [2026, 2, 8, "heart"], [2027, 2, 12, "heart"], [2027, 2, 13, "birthday"], [2027, 2, 14, "heart"], [2026, 2, 14, "heart"], [2026, 2, 15, null],
  [2026, 3, 4, null], [2026, 3, 5, "mimosa"], [2026, 3, 8, "mimosa"], [2026, 3, 9, null],
  [2026, 6, 5, null], [2026, 6, 6, "candle"], [2026, 6, 7, null],
  [2026, 7, 24, null], [2026, 7, 30, null], [2026, 7, 31, "sysadmin"], [2026, 8, 1, null],
  [2025, 7, 25, "sysadmin"], [2025, 7, 26, null],
  [2026, 9, 12, null], [2026, 9, 13, "programmer"], [2026, 9, 14, null],
  [2024, 9, 11, null], [2024, 9, 12, "programmer"], [2024, 9, 13, null],
  [2100, 9, 13, "programmer"],
  [2038, 4, 25, "easter"], [1954, 4, 18, "easter"], [1981, 4, 19, "easter"],
] as const)("local %i-%i-%i selects %s all day", (year, month, day, expected) => {
  for (const hour of [0, 23]) expect(seasonalLogo(new Date(year, month - 1, day, hour))).toBe(expected);
});

it("uses a one-day overlay instead of a matching range, then resumes the range", () => {
  const range = () => "easter" as const;
  expect(seasonalLogo(new Date(2026, 5, 6), range)).toBe("candle");
  expect(seasonalLogo(new Date(2026, 5, 7), range)).toBe("easter");
});
