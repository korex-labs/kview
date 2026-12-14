// @vitest-environment jsdom
import { Terminal } from "@xterm/xterm";
import { afterEach, expect, it } from "vitest";
import { localTerminalOutput } from "./localTerminalOutput";

// xterm styling is intentional here; remove only SGR sequences for text comparisons.
const sgr = /\x1b\[\d+m/g; // eslint-disable-line no-control-regex
let term: Terminal;
afterEach(() => term?.dispose());
function consoleFor(command: string) {
  term = new Terminal({ cols: 120, rows: 20, convertEol: true });
  const output = localTerminalOutput(command, s => term.write(s));
  const flush = () => new Promise<void>(resolve => term.write("", resolve));
  const line = (y: number) => term.buffer.active.getLine(y)!;
  const text = (y: number) => line(y).translateToString(true);
  const fg = (y: number, x: number) => {
    const cell = line(y).getCell(x)!;
    return cell.isFgDefault() ? undefined : cell.getFgColor();
  };
  return { ...output, flush, text, fg };
}

it("colors only complete aligned STATUS and READY values", async () => {
  const c = consoleFor("kubectl get pods -A -o wide");
  const rows = ["NAMESPACE  NAME     READY  STATUS            MESSAGE", "Running    Pending  1/1    Running           Error in Running", "default    Ready    0/2    CrashLoopBackOff  1/1 Running"];
  for (const ch of rows.join("\r\n")) c.append(ch);
  c.finish(); await c.flush();
  for (const [y, row] of rows.entries()) {
    expect(c.text(y)).toBe(row);
    for (let x = 0; x < row.length; x++) {
      const slot = y && x >= 20 && x < 23 ? (y === 1 ? 2 : 3) : y && x >= 27 && x < (y === 1 ? 34 : 43) ? (y === 1 ? 2 : 1) : undefined;
      expect(c.fg(y, x)).toBe(slot);
    }
  }
});

it.each(["k get pod/example --output=json", "helm list", "h compare values app --from 1 --to 2", "h list --failed --max 3", "h get values example", "helm status example -o json", "k events --output json"])("renders lossless inline JSON for %s", async command => {
  const c = consoleFor(command);
  const input = '{"n":9223372036854775807,"n":-0.00e+2,"s":"\\u0061\\"\\n\u009b","list":[true,null,{}]}';
  for (const ch of input) c.append(ch);
  c.finish(); await c.flush();
  const rows = Array.from({length: 10}, (_, i) => c.text(i));
  expect(rows).toEqual(['{','  "n": 9223372036854775807,','  "n": -0.00e+2,','  "s": "\\u0061\\"\\n\\u009b",','  "list": [','    true,','    null,','    {}','  ]','}']);
  expect(JSON.parse(rows.join("\n"))).toEqual(JSON.parse(input));
  expect([c.fg(1,2), c.fg(1,7), c.fg(3,7), c.fg(5,4), c.fg(1,5)]).toEqual([4,3,2,5,undefined]);
});

it.each(["k logs p -f", "k get pods -w -o json", "kubectl get pods --watch"])("streams partial %s output without waiting for exit or newline", async cmd => {
  const c = consoleFor(cmd); c.append("NAME  STATUS\nRunning  \x1b"); c.append("[2JReady"); await c.flush();
  expect(c.text(1)).toBe("Running  [2JReady"); expect(c.fg(1,0)).toBeUndefined();
});

it("flushes buffered stdout before plain stderr and keeps failed/invalid JSON plain", async () => {
  const c = consoleFor("k get pods -o json"); c.append('{"x":'); c.append("error\x1b[2J", "stderr"); c.finish(false); await c.flush();
  expect(c.text(0)).toBe('{"x":error[2J'); expect(c.fg(0,1)).toBeUndefined();
  for (const [s, success] of [['{"x":}', true], ['{"x":true}', false]] as const) {
    const output = localTerminalOutput("k get pods -o json", text => term.write(text));
    const y = term.buffer.active.cursorY; output.append(s); output.finish(success); await c.flush();
    expect(c.text(y)).toBe(s); expect(c.fg(y,1)).toBeUndefined();
  }
});

it.each([false, true])("styles namespace lists without changing source layout (compact=%s)", compact => {
  const entry = {apiVersion: "v1", kind: "Namespace", metadata: {name: "team-blue", labels: {team: "blue"}, managedFields: [{fieldsV1: {"f:metadata": {"f:labels": Object.fromEntries(Array.from({length: 24}, (_, i) => [`f:${i}`, {".": {}}]))}}}]}, status: {phase: "Active"}};
  const source = JSON.stringify({apiVersion: "v1", kind: "List", items: Array(compact ? 205 : 220).fill(entry)}, null, compact ? undefined : 4).replace('"Active"', '"Active","n":9223372036854775807,"n":-0.00e+2');
  expect(source.length < 128 * 1024).toBe(compact);
  const writes: string[] = [];
  const c = localTerminalOutput("k get ns -o json", s => writes.push(s));
  for (let i = 0; i < source.length; i += 83) c.append(source.slice(i, i + 83));
  c.finish();
  const styled = writes.join("");
  expect(styled.replace(sgr, "")).toBe(source + "\r\n");
  expect(styled).toContain('\x1b[33m-0.00e+2');
  expect(styled.lastIndexOf('\x1b[34m"phase"')).toBeGreaterThan(styled.length * 0.9);
  expect(writes.length).toBeLessThan(source.length / 4000 + 4);
});

it("flushes a split, oversized string before plain diagnostics without leaking color", () => {
  const writes: string[] = [];
  const c = localTerminalOutput("k get ns -o json", s => writes.push(s));
  const start = '{"annotation":"' + 'a'.repeat(140000) + '\\';
  c.append(start); expect(writes.length).toBeGreaterThan(1);
  c.append('"🪴'); c.append("denied", "stderr"); c.finish(false);
  expect(writes.join("").replace(sgr, "")).toBe(start + '"🪴denied\r\n');
  expect(writes.slice(-3)).toEqual([expect.stringContaining("\x1b[39m"), "denied", "\r\n"]);
});

it.each(["h get manifest web", "helm get hooks app --revision=2", "helm -n demo get --revision 2 manifest app"])("highlights Helm YAML: %s", async cmd => {
  const c = consoleFor(cmd);
  const yaml = "---\n# Source: app/templates/a.yaml\nkind: Service\n---\nkind: Deployment\n";
  c.append(yaml.slice(0, 37)); c.append(yaml.slice(37));
  expect(c.finish()).toBe(yaml);
  await c.flush();
  expect(c.fg(2, 0)).toBe(4);
  expect(c.fg(4, 0)).toBe(4);
  expect(c.text(4)).toBe("kind: Deployment");
});

it("keeps Helm notes plain even for a release called manifest", async () => {
  const c = consoleFor("h get notes manifest");
  c.append("kind: example\n");
  expect(c.finish()).toBeUndefined();
  await c.flush();
  expect(c.fg(0, 0)).toBeUndefined();
});

it.each(["k rollout history deploy/web --revision=2 -o yaml", "helm get values example --revision 2 -o yaml", "h list -oyaml", "helm get values example --output=yaml", "k list pods -A -o yaml", "kubectl get pod/test --output yaml", "k events -o=yaml", "k api-resources -o yaml"])("tees complete %s without changing stdout or copy text", cmd => {
  const chunks: string[] = [];
  const output = localTerminalOutput(cmd, s => chunks.push(s));
  const yaml = "---\nkey: |-\n  a: b\n  c\td\n# comment\n";
  for (const ch of yaml) output.append(ch);
  expect(output.finish()).toBe(yaml);
  expect(chunks.join("")).toContain("\x1b[34mkey\x1b[39m");
  expect(chunks.join("").replace(sgr, "")).toBe(yaml);
  expect(output.finish()).toBeUndefined();
});

it.each(["k get pods -o yaml", "k describe pod/example"])("keeps %s colored beyond both viewer limits", command => {
  for (const n of [600, 6000]) {
    const describe = command.includes("describe");
    const header = describe ? "Name: example\nNamespace: test\nKind: Pod\nAPI Version: v1\n" : "";
    const tail = describe ? "Events:\n  reason: plain\n" : "";
    const source = header + "  field: example\n".repeat(n) + "last: true\n" + tail;
    const writes: string[] = [];
    const output = localTerminalOutput(command, s => writes.push(s));
    for (let i = 0; i < source.length; i += 701) output.append(source.slice(i, i + 701));
    expect(output.finish()).toBeUndefined();
    const styled = writes.join("");
    expect(styled.replace(sgr, "")).toBe(source);
    expect(styled).toContain("\x1b[34mlast\x1b[39m: true\n" + tail);
  }
});

it("declines partial, unsafe, oversized and streaming output without decorating xterm", () => {
  for (const [command, text, stderr, success] of [
    ["h status r -o yaml", "ok: true", true, true], ["h history r -o yaml", "partial", false, false],
    ["k get pod -o yaml", "x\x1b[2J\u009b", false, true], ["h list -o yaml", "x".repeat(65537), false, true],
    ["h list -o yaml", "x\n".repeat(512), false, true], ["k get pods -w -o yaml", "event", false, true],
    ["k logs p -f", "line", false, true],
  ] as const) {
    const chunks: string[] = [];
    const output = localTerminalOutput(command, s => chunks.push(s));
    output.append(text);

    if (stderr) output.append("warning", "stderr");
    expect(output.finish(success)).toBeUndefined();
    expect(chunks.join("")).toContain(text.split("\x1b").join("").split("\u009b").join(""));
    expect(chunks.join("")).not.toContain("\x1b");
  }
});
