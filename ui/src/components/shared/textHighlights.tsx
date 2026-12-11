import React from "react";

export type TextRange = { start: number; end: number; color?: string };

// Consume sorted ranges across consecutive text leaves, independent of syntax tokens.
export function highlightLeaves(ranges: readonly TextRange[]) {
  let offset = 0;
  let index = 0;
  return (text: string): React.ReactNode => {
    const base = offset;
    offset += text.length;
    if (!ranges[index] || ranges[index].start >= offset) return text;
    const parts: React.ReactNode[] = [];
    let cursor = 0;
    while (index < ranges.length && ranges[index].start < offset) {
      const range = ranges[index];
      const start = Math.max(0, range.start - base);
      const end = Math.min(text.length, range.end - base);
      if (cursor < start) parts.push(text.slice(cursor, start));
      const segment = text.slice(start, end);
      parts.push(range.color
        ? <span key={start} style={{ color: range.color, fontWeight: 600, textShadow: "none" }}>{segment}</span>
        : <mark key={start}>{segment}</mark>);
      cursor = end;
      if (range.end > offset) break;
      index++;
    }
    if (cursor < text.length) parts.push(text.slice(cursor));
    return parts;
  };
}
