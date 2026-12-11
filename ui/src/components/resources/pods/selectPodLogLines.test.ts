import { expect, it } from "vitest";
import { selectPodLogEntries } from "./selectPodLogLines";

const texts = (lines: string[], filter: string, limit: number, context: boolean) =>
  selectPodLogEntries(lines.map(text => ({ container: "main", text })), filter, limit, context).map(row => row.text);

const lines = Array.from({ length: 28 }, (_, i) => [5, 7, 14, 24].includes(i) ? `Hit[.] ${i}` : `line ${i}`);

it("merges overlapping and touching windows and counts only omitted rows", () => {
  expect(texts(lines, " HIT[.] ", 100, true)).toEqual([
    "… 2 lines hidden …", ...lines.slice(2, 18), "… 3 lines hidden …", ...lines.slice(21),
  ]);
});

it("limits matches before adding context and clamps both buffer edges", () => {
  expect(texts(lines, "hit", 1, true)).toEqual(["… 21 lines hidden …", ...lines.slice(21)]);
  expect(texts(lines, "line 0", 1, true)).toEqual([...lines.slice(0, 4), "… 24 lines hidden …"]);
});

it("limits each container independently and never matches its prefix", () => {
  const lines = [
    { container: "main", text: "hit A" }, { container: "sidecar", text: "hit B" },
    { container: "sidecar", text: "hit C" }, { container: "sidecar", text: "other" },
  ];
  expect(selectPodLogEntries(lines, "hit", 1, false).map(l => l.text)).toEqual(["hit A", "hit C"]);
  expect(selectPodLogEntries(lines, "", 1, false).map(l => l.text)).toEqual(["hit A", "other"]);
  expect(selectPodLogEntries(lines, "sidecar", 10, true)).toEqual([]);
});

it("preserves plain filtering, blank queries and empty results", () => {
  expect(texts(lines, " HIT[.] ", 2, false)).toEqual([lines[14], lines[24]]);
  expect(texts(lines, "  ", 2, true)).toEqual(lines.slice(-2));
  expect(texts(lines, "missing", 2, true)).toEqual([]);
});
