import type { TextRange } from "../../shared/textHighlights";

function literalRanges(text: string, query: string): TextRange[] {
  const lower = text.toLowerCase();
  // Lowercasing can expand a character (e.g. İ). Translate UTF-16 offsets back
  // to the original string only when the lengths actually differ.
  const source: number[] = [];
  if (lower.length !== text.length) {
    let offset = 0;
    for (const char of text) {
      for (let i = 0; i < char.toLowerCase().length; i++) source.push(offset);
      offset += char.length;
    }
    source.push(text.length);
  }
  const ranges: TextRange[] = [];
  for (let i = lower.indexOf(query); i !== -1; i = lower.indexOf(query, i + 1)) {
    const start = source[i] ?? i;
    const last = i + query.length - 1;
    const end = source.length ? source[last] + (text.codePointAt(source[last])! > 0xffff ? 2 : 1) : last + 1;
    const prev = ranges[ranges.length - 1];
    if (prev && prev.end > start) prev.end = Math.max(prev.end, end);
    else ranges.push({ start, end });
  }
  return ranges;
}

export function podLogMatchRanges(raw: string, shown: string, query: string): TextRange[] {
  if (!query) return [];
  const ranges = literalRanges(raw, query);
  if (raw === shown) return ranges;
  // A trimmed literal starts and ends on non-whitespace. Map those endpoints
  // across indentation without treating formatter-inserted spaces as new hits.
  let pos = 0;
  let hit = 0;
  const mapped: TextRange[] = [];
  let start = 0;
  for (let i = 0; i < raw.length; i++) {
    if (/\s/.test(raw[i])) continue;
    while (pos < shown.length && /\s/.test(shown[pos])) pos++;
    // JSON.stringify may also normalize numbers, escapes, or object keys.
    if (shown[pos] !== raw[i]) return literalRanges(shown, query);
    if (i === ranges[hit]?.start) start = pos;
    if (i + 1 === ranges[hit]?.end) {
      mapped.push({ start, end: pos + 1 });
      hit++;
    }
    pos++;
  }
  return mapped;
}
