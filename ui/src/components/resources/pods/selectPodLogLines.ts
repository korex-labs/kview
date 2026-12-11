type Entry = { text: string; container: string };
type LogRow = { text: string; container?: string; match: boolean };

// Apply the Lines limit to matches before adding context from the retained buffer.
export function selectPodLogEntries(lines: Entry[], filter: string, limit: number, context: boolean): LogRow[] {
  const query = filter.trim().toLowerCase();
  const counts = new Map<string, number>();
  const selected: number[] = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    const { text, container } = lines[i];
    const count = counts.get(container) || 0;
    if ((limit > 0 && count >= limit) || (query && !text.toLowerCase().includes(query))) continue;
    selected.push(i);
    counts.set(container, count + 1);
  }
  selected.reverse();
  if (!query || !context || !selected.length) return selected.map(index => ({ ...lines[index], match: !!query }));

  const output: LogRow[] = [];
  const hits = new Set(selected);
  let next = 0;
  function gap(count: number) {
    if (count > 0) output.push({ text: `… ${count} ${count === 1 ? "line" : "lines"} hidden …`, match: false });
  }
  for (const index of selected) {
    const start = Math.max(0, index - 3);
    const end = Math.min(lines.length, index + 4);
    gap(start - next);
    for (let i = Math.max(next, start); i < end; i++) output.push({ ...lines[i], match: hits.has(i) });
    next = end;
  }
  gap(lines.length - next);
  return output;
}
