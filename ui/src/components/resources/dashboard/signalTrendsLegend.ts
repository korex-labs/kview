import { trendValue, type ChartLine } from "./signalTrends";

// Input is the displayed bucket projection, not the raw hourly window or stack totals.
export function trendLegendStats(line: ChartLine) {
  const values = line.points.map(point => trendValue(point, line.metric));
  const known = values.filter((value): value is number => value !== null);
  return {
    min: known.length ? Math.min(...known) : null,
    avg: known.length ? known.reduce((sum, value) => sum + value, 0) / known.length : null,
    max: known.length ? Math.max(...known) : null,
    last: values[values.length - 1] ?? null,
  };
}

export function formatTrendLegendValue(value: number | null): string {
  return value === null ? "—" : value.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

// Same hue family per slot across themes. The first ten cover the default Top 10;
// the second ten give larger Custom selections distinct swatches as well.
export const trendPalette = {
  light: ["#1261ae", "#c45100", "#00814a", "#943cb0", "#ad8100", "#c32f51", "#008499", "#69452f", "#45439a", "#68717a",
    "#489bdb", "#a56b51", "#6e841f", "#d26297", "#13716c", "#795780", "#aa3030", "#335b38", "#84794f", "#383a44"],
  dark: ["#59afff", "#ff913e", "#45c97a", "#ce85ff", "#f4d94c", "#ff6487", "#42d7de", "#d7a47d", "#9594ff", "#b0bac4",
    "#a6dcff", "#b88470", "#aaca62", "#ffb4db", "#65ab9d", "#ac91ba", "#e57766", "#a3d8ac", "#c1b483", "#e8e8ec"],
} as const;

// Keep surviving series in their slots when rankings or membership change.
export function trendColorSlots(keys: string[], previous: Map<string, number>): Map<string, number> {
  if (keys.length === previous.size && keys.every(key => previous.has(key))) return previous;
  const next = new Map<string, number>();
  for (const key of keys) if (previous.has(key)) next.set(key, previous.get(key)!);
  const used = new Set(next.values());
  let slot = 0;
  for (const key of keys) if (!next.has(key)) {
    while (used.has(slot)) slot++;
    next.set(key, slot++);
  }
  return next;
}
