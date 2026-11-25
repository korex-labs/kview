import { afterEach, expect, it, vi } from "vitest";
import { signalMetaText } from "./signalFormat";

const now = 1_800_000_000;
const signal = { kind: "Pod", severity: "high", score: 1, reason: "test" };
afterEach(() => vi.restoreAllMocks());

it.each([
  [now - 180, undefined, "3m ago", "3m ago"],
  [now - 180, -1, "3m ago", "3m ago"],
  [now - 180, now - 240, "3m ago", "3m ago"],
  [now - 180, now - 15, "3m ago", "15s ago"],
  [now - 180, now, "3m ago", "just now"],
  [undefined, undefined, "-", "-"],
] as const)("formats evidence times first=%s last=%s", (firstSeenAt, lastSeenAt, first, last) => {
  vi.spyOn(Date, "now").mockReturnValue(now * 1000);
  expect(signalMetaText({ ...signal, firstSeenAt, lastSeenAt }, true)).toBe(`First seen ${first} · Last verified ${last}`);
});
