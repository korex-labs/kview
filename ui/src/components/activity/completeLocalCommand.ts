import catalog from "./localCommandCatalog.generated.json";

type Flags = Record<string, string>;
const verbs: Record<string, Flags> = catalog.verbs;
const own = (obj: object, key: string) => Object.prototype.hasOwnProperty.call(obj, key);

function values(verb: string, flag: string, type: string) {
  if (type === "bool") return ["false", "true"];
  if (flag !== "-o" && flag !== "--output") return [];
  return verb === "version" || verb === "rollout history" ? ["json", "yaml"] : catalog.formats;
}

// Helm release names have a dedicated metadata source, never kubectl discovery.
function helmChoices(words: string[], prefix: string, suffix: string[], selected?: string): string[] | NameSlot {
  const { forms, formats } = catalog.helm;
  const flags: Flags = catalog.helm.flags;
  const types: Flags = catalog.helm.types;
  const used = new Set<string>();
  const valuesFor = (flag: string) => flags[flag] === "output" ? formats :
    flags[flag] === "namespace" && selected ? [selected] : types[flags[flag]] === "bool" ? ["false", "true"] : [];
  let matches = forms;
  const supports = (form: typeof forms[number], flag: string) =>
    form.flags.includes(flags[flag]) && (flag !== "-m" || form.path[0] === "list");
  const available = () => Object.keys(flags).filter(flag => !used.has(flags[flag]) && matches.some(form => supports(form, flag)));
  let position = 0;
  let positionalOnly = false;
  for (let i = 1; i < words.length; i++) {
    const word = words[i];
    if (!positionalOnly && word === "--") { positionalOnly = true; continue; }
    if (!positionalOnly && word.startsWith("-")) {
      const [flag] = word.split("=");
      if (!own(flags, flag) || used.has(flags[flag])) return [];
      matches = matches.filter(form => supports(form, flag));
      if (!matches.length) return [];
      used.add(flags[flag]);
      if (types[flags[flag]] === "bool" && !word.includes("=")) continue;
      const value = word.includes("=") ? word.slice(flag.length + 1) : words[++i];
      if (value === undefined) return valuesFor(flag);
      if (!value || (valuesFor(flag).length && !valuesFor(flag).includes(value))) return [];
      if (types[flags[flag]] === "int" && (!/^\d+$/.test(value) || (flags[flag] !== "offset" && !Number(value)))) return [];
      continue;
    }
    matches = matches.filter(({ path, release }) => path[position] === word ||
      (release && position === path.length && !word.startsWith("-")));
    if (!matches.length) return [];
    position++;
  }
  if (!positionalOnly && prefix.startsWith("-")) {
    const [flag] = prefix.split("=");
    if (!prefix.includes("=")) return available();
    return available().includes(flag) ? valuesFor(flag).map(v => `${flag}=${v}`) : [];
  }
  const next = matches.flatMap(({ path }) => path.slice(position, position + 1));
  if (next.length) return [...new Set(next)];
  if (matches.some(form => form.release && form.path.length === position) && /^[a-z0-9.-]*$/.test(prefix)) {
    // Validate flags after the cursor too, especially an overriding namespace.
    if (suffix.length) {
      const checked = helmChoices([...words, "placeholder", ...suffix], "", [], selected);
      if (!Array.isArray(checked) || !checked.length) return [];
    }
    return { resource: "helm:release", lead: "" };
  }
  return !prefix && !positionalOnly && matches.some(({ path, release }) => position === path.length + Number(release))
    ? available() : [];
}

// Like the dispatcher, tokenize on whitespace, not shell quoting. Consume flag
// arguments before deciding whether we're at the verb, resource, or object name.
type NameSlot = { resource: string; lead: string; namespace?: string };
function choices(words: string[], prefix: string, suffix: string[], selected?: string): string[] | "resources" | NameSlot {
  if (!words.length) return [...catalog.clients, "help"];
  if (!catalog.clients.includes(words[0])) return [];
  if (catalog.helm.clients.includes(words[0])) return helmChoices(words, prefix, suffix, selected);
  const commands = verbs;
  let verb = "";
  let flags: Flags = catalog.flags;
  let position = 0;
  let first = "";
  let namespace: string | undefined;
  let all = false;
  // Read flags identically on either side of the cursor. In particular, never
  // mistake a selector or output-format argument for a namespace override.
  function readFlag(tokens: string[], i: number) {
    const word = tokens[i];
    const [flag] = word.split("=");
    if (!own(flags, flag)) return undefined;
    const value = word.includes("=") ? word.slice(word.indexOf("=") + 1) : flags[flag] === "bool" ? "true" : tokens[++i];
    if (flag === "-n" || flag === "--namespace") namespace = value;
    if (flag === "-A" || flag === "--all-namespaces") all = value !== "false";
    return { flag, value, end: i };
  }
  let positionalOnly = false;
  for (let i = 1; i < words.length; i++) {
    const word = words[i];
    if (!positionalOnly && word === "--") { positionalOnly = true; continue; }
    if (!positionalOnly && word.startsWith("-")) {
      const parsed = readFlag(words, i);
      if (!parsed) return [];
      if (parsed.value === undefined) return values(verb, parsed.flag, flags[parsed.flag]);
      i = parsed.end;
    } else if (!verb) {
      if (!own(commands, word)) return [];
      verb = word;
      flags = commands[verb];
    } else if (!position && own(commands, `${verb} ${word}`)) {
      verb += ` ${word}`;
      flags = commands[verb];
    } else {
      if (!position) first = word;
      position++;
    }
  }
  if (!positionalOnly && prefix.startsWith("-")) {
    const eq = prefix.indexOf("=");
    if (eq < 0) return Object.keys(flags);
    const flag = prefix.slice(0, eq);
    return own(flags, flag) ? values(verb, flag, flags[flag]).map(v => `${flag}=${v}`) : [];
  }
  if (!verb || (verb === "help" && !position)) return Object.keys(commands).filter(v => !v.includes(" "));
  if (!position && !positionalOnly) {
    const children = Object.keys(commands).filter(v => v.startsWith(`${verb} `)).map(v => v.slice(verb.length + 1));
    if (children.length) return children;
  }
  if (["get", "list", "describe"].includes(verb) && !position && !prefix.includes("/")) return "resources";
  const typed = ["get", "list", "describe", "wait", "rollout history", "rollout status"].includes(verb);
  const logs = verb === "log" || verb === "logs";
  const slash = prefix.indexOf("/");
  const lead = slash >= 0 ? prefix.slice(0, slash + 1) : "";
  let resource = "";
  const multi = verb === "get" || verb === "list";
  if (slash >= 0 && ((!position && (typed || logs)) || (multi && first.includes("/")))) resource = lead.slice(0, -1);
  else if (typed && (position === 1 || (multi && position > 1)) && slash < 0) resource = first;
  else if (!position && slash < 0 && (logs || verb === "top pod")) resource = "pods";
  if (logs && !["pod", "po", "pods", "deployment"].includes(resource)) return [];
  if (resource && /^[a-z0-9][a-z0-9.-]*$/.test(resource) && /^[a-z0-9.-]*$/.test(prefix.slice(lead.length))) {
    // Flags after the cursor still determine the namespace of the command.
    for (let i = 0; !positionalOnly && i < suffix.length; i++) {
      const word = suffix[i];
      if (word === "--") break;
      if (!word.startsWith("-")) continue;
      const parsed = readFlag(suffix, i);
      if (parsed?.value === undefined) return [];
      i = parsed.end;
    }
    if (!all) return { resource, lead, namespace };
    return [];
  }
  return !prefix && !positionalOnly ? Object.keys(flags) : [];
}

// Cursor offsets use JS string (UTF-16) indices. Options are display-only;
// a unique match is committed immediately, never executed.
function completionSlot(line: string, cursor: number, selected?: string) {
  cursor = Math.max(0, Math.min(cursor, line.length));
  const left = line.slice(0, cursor);
  const prefix = left.match(/\S*$/)![0];
  const before = left.slice(0, left.length - prefix.length);
  return { before, prefix, choices: choices(before.match(/\S+/g) ?? [], prefix, line.slice(cursor).replace(/^\S*/, "").match(/\S+/g) ?? [], selected) };
}

export function nameSlot(line: string, cursor: number, selected?: string) {
  const slot = completionSlot(line, cursor, selected).choices;
  return typeof slot === "object" && !Array.isArray(slot) ? slot : undefined;
}

export function needsResourceCatalog(line: string, cursor: number) {
  return completionSlot(line, cursor).choices === "resources";
}

export function completeLocalCommand(line: string, cursor: number, resources: string[] = [], names: string[] = [], selected?: string) {
  cursor = Math.max(0, Math.min(cursor, line.length));
  const slot = completionSlot(line, cursor, selected);
  const { before, prefix, choices } = slot;
  const candidates = choices === "resources" ? resources : Array.isArray(choices) ? choices : names.map(n => choices.lead + n);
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
