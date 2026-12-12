import catalog from "./localCommandCatalog.generated.json";

type Flags = Record<string, string>;
const verbs: Record<string, Flags> = catalog.verbs;
const own = (obj: object, key: string) => Object.prototype.hasOwnProperty.call(obj, key);

function values(verb: string, flag: string, type: string) {
  if (type === "bool") return ["false", "true"];
  if (flag !== "-o" && flag !== "--output") return [];
  return verb === "version" ? ["json", "yaml"] : catalog.formats;
}

// Like the dispatcher, tokenize on whitespace, not shell quoting. Consume flag
// arguments before deciding whether we're at the verb, resource, or object name.
function choices(words: string[], prefix: string): string[] | "resources" {
  if (!words.length) return [...catalog.clients, "help"];
  if (!catalog.clients.includes(words[0])) return [];
  let verb = "";
  let flags: Flags = catalog.flags;
  let position = 0;
  let positionalOnly = false;
  for (let i = 1; i < words.length; i++) {
    const word = words[i];
    if (!positionalOnly && word === "--") { positionalOnly = true; continue; }
    if (!positionalOnly && word.startsWith("-")) {
      const [flag] = word.split("=");
      if (!own(flags, flag)) return [];
      if (!word.includes("=") && flags[flag] !== "bool" && ++i === words.length) return values(verb, flag, flags[flag]);
    } else if (!verb) {
      if (!own(verbs, word)) return [];
      verb = word;
      flags = verbs[verb];
    } else if (!position && own(verbs, `${verb} ${word}`)) {
      verb += ` ${word}`;
      flags = verbs[verb];
    } else {
      position++;
    }
  }
  if (!positionalOnly && prefix.startsWith("-")) {
    const eq = prefix.indexOf("=");
    if (eq < 0) return Object.keys(flags);
    const flag = prefix.slice(0, eq);
    return own(flags, flag) ? values(verb, flag, flags[flag]).map(v => `${flag}=${v}`) : [];
  }
  if (!verb || (verb === "help" && !position)) return Object.keys(verbs).filter(v => !v.includes(" "));
  if (!position && !positionalOnly) {
    const children = Object.keys(verbs).filter(v => v.startsWith(`${verb} `)).map(v => v.slice(verb.length + 1));
    if (children.length) return children;
  }
  if (["get", "list", "describe"].includes(verb) && !position && !prefix.includes("/")) return "resources";
  return !prefix && !positionalOnly ? Object.keys(flags) : [];
}

// Cursor offsets use JS string (UTF-16) indices. Options are display-only;
// a unique match is committed immediately, never executed.
function completionSlot(line: string, cursor: number) {
  cursor = Math.max(0, Math.min(cursor, line.length));
  const left = line.slice(0, cursor);
  const prefix = left.match(/\S*$/)![0];
  const before = left.slice(0, left.length - prefix.length);
  return { before, prefix, choices: choices(before.match(/\S+/g) ?? [], prefix) };
}

export function needsResourceCatalog(line: string, cursor: number) {
  return completionSlot(line, cursor).choices === "resources";
}

export function completeLocalCommand(line: string, cursor: number, resources: string[] = []) {
  cursor = Math.max(0, Math.min(cursor, line.length));
  const slot = completionSlot(line, cursor);
  const { before, prefix } = slot;
  const candidates = slot.choices === "resources" ? resources : slot.choices;
  const options = candidates.filter(v => v.startsWith(prefix)).sort();
  if (!options.length) return { line, cursor, options };
  let replacement = options[0];
  for (const option of options) {
    while (!option.startsWith(replacement)) replacement = replacement.slice(0, -1);
  }
  const single = options.length === 1;
  if (!single && replacement === prefix) return { line, cursor, options };
  // Replace the remainder of this word, retaining an attached flag value or
  // resource/name suffix when editing its key. Never rewrite later arguments.
  const right = line.slice(cursor);
  const tail = right.match(/^\S*/)![0];
  const delimiter = prefix.startsWith("-") ? "=" : "/";
  const attached = !prefix.includes(delimiter) ? tail.indexOf(delimiter) : -1;
  const tokenEnd = attached < 0 ? tail.length : attached;
  // If the common extension is already under the cursor, advance over it
  // rather than shortening an existing, possibly complete, argument.
  const consumed = !single && (prefix + tail).startsWith(replacement)
    ? replacement.length - prefix.length : tokenEnd;
  const after = right.slice(consumed);
  let next = before + replacement;
  let offset = next.length;
  if (single && attached < 0) {
    if (!after) next += " ";
    offset++;
  }
  return { line: next + after, cursor: offset, options: single ? [] : options };
}
