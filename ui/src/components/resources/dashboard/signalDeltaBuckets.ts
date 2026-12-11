import { deltaSeverity, trendFirstSeen, trendValue, type ChartLine } from "./signalTrends";

// Project each original observation before grouping: an unsigned observation
// in a coarse bucket must not acquire its neighbour's direction.
export function deltaBuckets(line: ChartLine, size: number) {
  const severity = line.metric in deltaSeverity ? deltaSeverity[line.metric as keyof typeof deltaSeverity] : undefined;
  const buckets = [];
  for (let i = 0; i < line.points.length; i += size) {
    const bucket = { added: 0, removed: 0, firstSeen: 0, reclassified: 0, undirected: 0 };
    for (const point of line.points.slice(i, i + size)) {
      const d = point.directionalDelta;
      if (!d) {
        // Legacy discovery counts are group totals, not severity breakdowns.
        const firstSeen = severity ? 0 : trendFirstSeen(point);
        bucket.firstSeen += firstSeen;
        bucket.undirected += (trendValue(point, line.metric) ?? 0) - firstSeen;
        continue;
      }
      for (const key of ["added", "removed", "firstSeen"] as const) {
        const counts = d[key];
        bucket[key] += severity ? counts[severity] : counts.high + counts.medium + counts.low;
      }
      if (!severity) {
        bucket.added -= d.reclassified;
        bucket.removed -= d.reclassified;
        bucket.reclassified += d.reclassified;
      }
    }
    buckets.push(bucket);
  }
  return buckets;
}
export function deltaTooltip(b: ReturnType<typeof deltaBuckets>[number]) {
  const entries = [b.added && `+${b.added.toLocaleString()}`, b.removed && `−${b.removed.toLocaleString()}`,
    b.firstSeen && `${b.firstSeen.toLocaleString()} first seen`, b.reclassified && `${b.reclassified.toLocaleString()} reclassified`,
    b.undirected && `|${b.undirected.toLocaleString()}|`].filter(Boolean);
  if (!entries.length) return null;
  return entries.join(" / ");
}
