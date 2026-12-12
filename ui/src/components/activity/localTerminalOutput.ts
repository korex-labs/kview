import { yamlLineParts } from "../shared/yamlLineParts";

// Strip remote controls before writing to xterm, including split introducers.
export const plainOutput = (text: string) => text.replace(/(?![\n\t])\p{Cc}/gu, "");
export const plainLine = (text: string) => text.replace(/\r\n|[\r\n\t]/g, " ").replace(/\p{Cc}/gu, "");

const color = (slot: number, text: string) => `\x1b[${slot}m${text}\x1b[39m`;
const maxJson = 128 * 1024;
const maxRow = 8192;

type Mode = "plain" | "table" | "json" | "yaml" | "describe";
function outputMode(command: string): Mode {
  const [cli, verb, ...args] = command.trim().split(/\s+/);
  if (/^(k|kubectl)$/.test(cli) && verb === "describe") return "describe";
  const helm = /^(h|helm)$/.test(cli);
  const get = /^(get|list)$/.test(verb);
  if (helm ? !/^(get|list|history|status)$/.test(verb) : !/^(k|kubectl)$/.test(cli) || !(get || /^(events|api-resources)$/.test(verb))) return "plain";
  let format = "";
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "-o" || arg === "--output") format = args[++i];
    else if (/^(?:--output=|-o=?).+/.test(arg)) format = arg.replace(/^(?:--output=|-o=?)/, "");
    else if (/^(?:-n|-l|--for|--api-group|--verbs|--namespace|--selector|--field-selector)$/.test(arg)) i++;
    else if (/^(?:--(?:namespace|selector|field-selector)=.+|-A|--all-namespaces|--no-headers)$/.test(arg)) continue;
    else if (!/^[\w./,-]+$/.test(arg) || arg.startsWith("-")) return "plain"; // includes -w / --watch
  }
  if (format === "yaml") return "yaml";
  if (format === "json" || (helm && format === "")) return "json";
  return !helm && get && !args.includes("--no-headers") && (format === "" || format === "wide") ? "table" : "plain";
}

// Validate syntax only. Never render from parsed JS values: both duplicate
// members and the spelling of numeric/string tokens belong to the CLI output.
// Empty means invalid (plain output); undefined means valid but over budget.
function prettyJson(text: string): string | undefined {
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

// Stream the original layout once pretty-printing no longer fits. Carry only
// lexical state between blocks, never a whole token (annotations can be huge).
function jsonHighlighter(write: (s: string) => void) {
  const objects: boolean[] = [];
  let depth = 0, key = false, string = 0, escaped = false, atom = 0;
  return (block: string) => {
    let out = "", active = 0, start = 0;
    for (let i = 0; i < block.length; i++) {
      const ch = block[i];
      let slot = 0;
      if (string) {
        slot = string;
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') string = 0;
      } else if (ch === '"') {
        atom = 0; slot = string = key ? 34 : 32;
      } else if (ch === "{" || ch === "[") {
        if (depth++ < 64) objects.push(ch === "{");
        key = ch === "{"; atom = 0;
      } else if (ch === "}" || ch === "]") {
        if (depth > 0 && --depth < 64) objects.pop();
        key = false; atom = 0;
      } else if (ch === "," || ch === ":" || /\s/.test(ch)) {
        if (ch === ",") key = depth <= 64 && !!objects[depth - 1];
        if (ch === ":") key = false;
        atom = 0;
      } else {
        slot = atom ||= /[-\d]/.test(ch) ? 33 : 35;
      }
      if (slot !== active) {
        out += block.slice(start, i) + (slot ? `\x1b[${slot}m` : "\x1b[39m");
        active = slot; start = i;
      }
    }
    if (block) write(out + block.slice(start) + (active ? "\x1b[39m" : ""));
  };
}

function cellColor(column: string, value: string) {
  if (column === "READY") {
    const ratio = /^(\d+)\/(\d+)$/.exec(value);
    if (ratio) return ratio[1] === ratio[2] && ratio[1] !== "0" ? 32 : 33;
    if (value === "True" || value === "False" || value === "Unknown") return value === "True" ? 32 : 33;
  }
  if (column === "STATUS") {
    if (/^(Running|Ready|Active|Completed|Succeeded|Bound|Available)$/.test(value)) return 32;
    if (/^(Pending|Terminating|ContainerCreating|Initializing|Unknown)$/.test(value)) return 33;
    if (/^(Failed|Error|CrashLoopBackOff|ImagePullBackOff|ErrImagePull|NotReady|OOMKilled|Evicted)$/.test(value)) return 31;
  }
}

// Kubectl aligns space-padded columns or separates them with tabs. Require
// matching boundaries, not word positions (a free-text cell may contain spaces).
const fields = (line: string, tabbed: boolean) => Array.from(line.trimEnd().matchAll(tabbed ? /[^\t]+/g : /[^\s]+(?: [^\s]+)*/g));
function tableRow(line: string, columns: RegExpMatchArray[], tabbed: boolean) {
  const cells = fields(line, tabbed);
  if (columns.length !== cells.length) return line;
  if (tabbed) {
    // Do not collapse empty fields and shift the meaning of subsequent cells.
    if (line.split("\t").length !== columns.length) return line;
  } else if (cells.some((m, i) => m.index !== columns[i].index)) return line;
  let result = "", start = 0;
  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i];
    const slot = cellColor(columns[i][0], cell[0]);
    if (slot) {
      result += line.slice(start, cell.index) + color(slot, cell[0]);
      start = cell.index! + cell[0].length;
    }
  }
  return result + line.slice(start);
}

export function localTerminalOutput(command: string, write: (text: string) => void) {
  const requested = outputMode(command);
  let mode = requested;
  // Buffer only bounded, finite structured output. Watches and logs bypass this path.
  let yaml: string | undefined = (requested === "yaml" || requested === "describe") ? "" : undefined;
  let pending = "", atLineStart = true, tabbed = false;
  let columns: RegExpMatchArray[] | undefined;
  const highlight = jsonHighlighter(write);
  const blockSize = 4096;
  let streamingJson = false;
  // Viewer retention is independent of terminal styling. Only retain an
  // unfinished line when rendering larger reports; pass long lines through.
  let yamlLine = "", longLine = false, headerIndex = 0, events = false;
  const headers = ["Name: ", "Namespace: ", "Kind: ", "API Version: "];
  function yamlRows(raw: string, final = false) {
    const safe = plainOutput(raw);
    if (safe) atLineStart = safe.endsWith("\n");
    let styled = "";
    function line(text: string) {
      if (requested === "describe") {
        if (headerIndex < headers.length) {
          if (!text.startsWith(headers[headerIndex++])) events = true;
          return text;
        }
        if (text === "Events:") events = true;
        if (events) return text;
      }
      return yamlLineParts(text).map(p => p.kind === "key" ? color(34, p.text) : p.kind === "comment" ? color(36, p.text) : p.text).join("");
    }
    let start = 0;
    while (start < safe.length) {
      const end = safe.indexOf("\n", start);
      const part = safe.slice(start, end < 0 ? undefined : end);
      if (longLine || yamlLine.length + part.length > maxRow) {
        styled += yamlLine + part; yamlLine = ""; longLine = true;
      } else yamlLine += part;
      if (end < 0) break;
      styled += (longLine ? "" : line(yamlLine)) + "\n";
      longLine = false; yamlLine = ""; start = end + 1;
    }
    if (final && yamlLine) { styled += line(yamlLine); yamlLine = ""; }
    if (styled) write(styled);
  }
  function drainJson() {
    while (pending.length >= blockSize) {
      const end = /[\uD800-\uDBFF]/.test(pending[blockSize - 1]) ? blockSize - 1 : blockSize;
      highlight(pending.slice(0, end)); pending = pending.slice(end);
    }
  }
  function fallback() {
    if (streamingJson) { highlight(pending); pending = ""; streamingJson = false; }
    mode = "plain";
    if (pending) write(plainOutput(pending));
    pending = "";
  }
  function row(line: string) {
    if (columns) return tableRow(line, columns, tabbed);
    if (/^(?:NAMESPACE[ \t]+)?NAME(?:[ \t]+[A-Z][A-Z0-9()/%._-]*)+[ \t]*$/.test(line)) {
      tabbed = line.includes("\t");
      columns = fields(line, tabbed);
      if (tabbed && columns.length !== line.split("\t").length) mode = "plain";
      return `\x1b[1m${line}\x1b[0m`;
    }
    mode = "plain";
    return line;
  }
  return {
    describe: requested === "describe",
    append(raw: string, stream: "stdout" | "stderr" = "stdout") {
      if (!raw) return;
      if (yaml !== undefined) {
        if (stream === "stdout" && yaml.length + raw.length <= 64 * 1024) { yaml += raw; return; }
        if (stream === "stdout") yamlRows(yaml);
        else if (yaml) { write(plainOutput(yaml)); atLineStart = yaml.endsWith("\n"); }
        yaml = undefined;
      }
      if (mode === "yaml" || mode === "describe") {
        if (stream === "stdout") { yamlRows(raw); return; }
        yamlRows("", true);
      }
      if (stream === "stderr") fallback(); // preserve ordering, never decorate diagnostics
      if (requested === "json" && stream === "stdout") {
        // DEL and C1 controls are legal inside JSON strings, but not safe in xterm.
        for (let i = 0; i < raw.length; i += blockSize) {
          const safe = raw.slice(i, i + blockSize).replace(/[\u007f-\u009f]/g, ch => "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0"));
          atLineStart = safe.endsWith("\n");
          if (mode !== "json") { write(plainOutput(safe)); continue; }
          if (!streamingJson && pending.length + safe.length <= maxJson) { pending += safe; continue; }
          if (!streamingJson) { pending = plainOutput(pending); streamingJson = true; }
          pending += plainOutput(safe); drainJson();
        }
        return;
      }
      const text = plainOutput(raw);
      if (!text) return;
      atLineStart = text.endsWith("\n");
      let start = 0;
      while (mode === "table" && start < text.length) {
        const nl = text.indexOf("\n", start);
        const end = nl === -1 ? text.length : nl;
        if (pending.length + end - start > maxRow) { fallback(); break; }
        pending += text.slice(start, end);
        if (nl === -1) {
          if (!columns && !("NAMESPACE".startsWith(pending) || /^(?:NAME|NAMESPACE)[ \t]/.test(pending))) fallback();
          return;
        }
        write(row(pending) + "\n"); pending = ""; start = nl + 1;
      }
      if (start < text.length) write(text.slice(start));
    },
    finish(success = true) {
      if (success && mode === "json" && !streamingJson) {
        const pretty = prettyJson(pending);
        if (pretty === undefined) { streamingJson = true; drainJson(); }
        else if (pretty) { write(pretty); pending = ""; atLineStart = true; }
      } else if (success && pending && mode === "table") { write(row(pending)); pending = ""; }
      const report = yaml;
      let result = report;
      if (requested === "describe" && report) {
        // describeOne writes four summary fields, yaml.Marshal(body), then
        // optionally an unindented Events: marker and free-form event messages.
        const header = /^Name: [^\r\n]*\r?\nNamespace: [^\r\n]*\r?\nKind: [^\r\n]*\r?\nAPI Version: [^\r\n]*\r?\n/.exec(report)?.[0] ?? "";
        const body = report.slice(header.length);
        const events = /^Events:\r?$/m.exec(body)?.index ?? body.length;
        result = header ? body.slice(0, events) : undefined;

      }
      yaml = undefined;
      const viewable = success && result?.trim() && !/(?![\n\t]|\r\n)\p{Cc}/u.test(report!) && result.split("\n", 513).length <= 512;
      if (report && (!success || /(?![\n\t]|\r\n)\p{Cc}/u.test(report))) {
        const safe = plainOutput(report); write(safe); atLineStart = safe.endsWith("\n");
      } else if (mode === "yaml" || mode === "describe") yamlRows(report ?? "", true);
      fallback();
      if (!atLineStart) write("\r\n");
      if (viewable) return result;
    },
  };
}
