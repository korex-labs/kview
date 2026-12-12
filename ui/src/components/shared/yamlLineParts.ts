export function yamlLineParts(line: string) {
  if (/^\s*#/.test(line)) {
    return [{ text: line, kind: "comment" as const }];
  }
  const match = line.match(/^(\s*)(-\s*)?([^#\s][^:\n]*?)(:\s*)(.*)$/);
  if (!match) {
    return [{ text: line, kind: "plain" as const }];
  }
  const [, indent = "", list = "", key = "", colon = "", value = ""] = match;
  return [
    { text: indent, kind: "plain" as const },
    { text: list, kind: "punctuation" as const },
    { text: key, kind: "key" as const },
    { text: colon, kind: "punctuation" as const },
    { text: value, kind: "plain" as const },
  ].filter((part) => part.text !== "");
}
