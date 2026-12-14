export const maxJson = 128 * 1024;

// Validate syntax only. Never render from parsed JS values: both duplicate
// members and the spelling of numeric/string tokens belong to the source.
// Empty means invalid (plain output); undefined means valid but over budget.
export function prettyJson(text: string, color: (slot: number, token: string) => string = (_, token) => token): string | undefined {
  if (text.length > maxJson) return;
  try { JSON.parse(text); } catch { return ""; }
  const tokens = text.match(/"(?:\\.|[^"\\])*"|[{}[\],:]|[^\s{}[\],:"]+/g) ?? [];
  let depth = 0, out = "";
  const indent = () => "\n" + "  ".repeat(depth);
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    switch (t) {
      case "{": case "[":
        if (++depth > 64) return;
        out += t;
        if (tokens[i + 1] !== "}" && tokens[i + 1] !== "]") out += indent();
        break;
      case "}": case "]":
        depth--;
        if (tokens[i - 1] !== "{" && tokens[i - 1] !== "[") out += indent();
        out += t; break;
      case ":": out += ": "; break;
      case ",": out += "," + indent(); break;
      default: out += color(t.startsWith('"') ? tokens[i + 1] === ":" ? 34 : 32 : /^[-\d]/.test(t) ? 33 : 35, t);
    }
    if (out.length > 4 * maxJson) return;
  }
  return out + "\n";
}
