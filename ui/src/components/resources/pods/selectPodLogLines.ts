type LogRow = { text: string; match: boolean };

// Apply the Lines limit to matches before adding context from the retained buffer.
export function selectPodLogLines(lines: string[], filter: string, limit: number, context: boolean): LogRow[] {
  const query = filter.trim().toLowerCase();
  if (!query) return (limit > 0 ? lines.slice(-limit) : lines).map(text => ({ text, match: false }));

  const matches: number[] = [];
  lines.forEach((line, index) => {
    if (line.toLowerCase().includes(query)) matches.push(index);
  });
  const selected = limit > 0 ? matches.slice(-limit) : matches;
  if (!context || !selected.length) return selected.map(index => ({ text: lines[index], match: true }));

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
    for (let i = Math.max(next, start); i < end; i++) output.push({ text: lines[i], match: hits.has(i) });
    next = end;
  }
  gap(lines.length - next);
  return output;
}
