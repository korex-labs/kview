import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Box, Dialog, DialogActions, DialogContent, DialogTitle, Typography } from "@mui/material";
import CodeBlock from "../shared/CodeBlock";
import { AppButton } from "../shared/AppActions";
import { createActivityXterm } from "./activityXterm";
import { localLabel, useLocalTerminals, type LocalTerminal } from "./localTerminals";
import { commandLimitMessage, commandTooLong } from "./runLocalCommandLimits";
import { runLocalCommand } from "./runLocalCommand";
import { localObjectNames, localResourceCatalog } from "./localResourceCatalog";
import { completeLocalCommand, nameSlot, needsResourceCatalog } from "./completeLocalCommand";
import { localTerminalOutput, plainLine, plainOutput } from "./localTerminalOutput";

const maxHistory = 100;
const colors = { ready: "", success: "\x1b[32m", failed: "\x1b[31m", interrupted: "\x1b[33m" };

export default function LocalTerminalView({ session, token, active, focusNonce }: {
  session: LocalTerminal; token: string; active: boolean; focusNonce: number;
}) {
  const host = useRef<HTMLDivElement>(null);
  const visible = useRef(active);
  const { close } = useLocalTerminals();
  const controls = useRef<{ focus(): void; interrupt(): void } | null>(null);
  const [status, setStatus] = useState("Ready");
  const [yaml, setYaml] = useState<string>();
  const [describeYaml, setDescribeYaml] = useState(false);
  const [viewYaml, setViewYaml] = useState(false);
  const revision = useRef(0);
  useLayoutEffect(() => { visible.current = active; revision.current++; }, [active]);

  useLayoutEffect(() => {
    setStatus("Ready");
    setYaml(undefined); setViewYaml(false);
    const node = host.current!;
    const { term, fitAddon } = createActivityXterm();
    term.open(node);
    term.textarea?.setAttribute("aria-label", "Local command");
    term.write("\x1b[?2004h"); // Distinguish paste (even a single CR) from Enter.
    const contextLabel = plainLine(session.context);
    const namespaceLabel = plainLine(session.namespace || "default");
    const scope = `${contextLabel}/${namespaceLabel}`;
    function syncPalette() {
      const css = getComputedStyle(node);
      const token = (name: string) => css.getPropertyValue(name).trim();
      if (!token("--code-bg")) return;
      term.options.theme = { background: token("--code-bg"), foreground: token("--code-text"),
        cursor: token("--code-text"), green: token("--log-source-1"), blue: token("--log-source-0"), yellow: token("--log-source-5"),
        red: token("--chip-error-fg"), magenta: token("--log-source-2") };
    }
    syncPalette();
    const themeObserver = new MutationObserver(syncPalette);
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    const lifetime = new AbortController();
    let catalog: Promise<string[]> | undefined;
    let pendingNames: AbortController | undefined;
    function timestamp() {
      const now = new Date();
      return "[" + [now.getHours(), now.getMinutes(), now.getSeconds()].map(v => String(v).padStart(2, "0")).join(":") + "]";
    }
    let draft = Array.from(session.initialDraft || "");
    let cursor = draft.length;
    let running: AbortController | null = null;
    let output: ReturnType<typeof localTerminalOutput> | null = null;
    const history: string[] = [];
    let index = 0;
    let saved = { line: "", cursor: 0 };
    let time = timestamp();
    let color = colors.ready;
    function completed(result: keyof typeof colors, label: string) {
      time = timestamp();
      color = colors[result];
      setStatus(label);
    }
    function styled(prefix: string) {
      const clock = prefix ? `\x1b[32m${time}\x1b[39m ` : "";
      const labels = prefix === `${time} ${scope} ` ? `\x1b[34m${contextLabel}\x1b[39m/\x1b[33m${namespaceLabel}\x1b[39m ` : "";
      return clock + labels + (color ? `${color}$\x1b[39m` : "$") + ": ";
    }
    function recall(direction: number) {
      if (running) return;
      const next = Math.max(0, Math.min(history.length, index + direction));
      if (next === index) return;
      if (index === history.length) saved = { line: draft.join(""), cursor };
      index = next;
      draft = Array.from(history[index] ?? saved.line);
      cursor = index === history.length ? saved.cursor : draft.length;
    }

    function draw() {
      if (running) return; // Hold typeahead until the stream ends.
      // Keep the editable viewport on one row, even with double-width glyphs.
      // Save the actual xterm cursor rather than estimating Unicode cell widths.
      const room = Math.max(1, term.cols - 1);
      const full = `${time} ${scope} `;
      // ASCII occupies one cell; budget two for other code points. Don't
      // shorten a normal ASCII scope merely because the draft could be wide.
      const cells = (s: string) => Array.from(s).reduce((n, ch) => n + (ch.charCodeAt(0) < 128 ? 1 : 2), 0);
      const prefix = cells(full) + 5 <= room ? full : time.length + 6 <= room ? time + " " : "";
      const width = Math.max(1, Math.floor((room - cells(prefix) - 3) / 2));
      const start = Math.max(0, cursor - width);
      term.write(`\r\x1b[2K${styled(prefix)}${draft.slice(start, cursor).join("")}\x1b7${draft.slice(cursor, start + width).join("")}\x1b8`);
    }
    function interrupt() {
      revision.current++;
      if (running) { running.abort(); running = null; output?.finish(false); output = null; }
      else { draft = []; cursor = 0; }
      term.write("^C\r\n");
      index = history.length;
      completed("interrupted", "Interrupted");
      draw();
    }
    function rejected(line: string) {
      if (!commandTooLong(line)) return false;
      term.write(`\r\n${commandLimitMessage}; input rejected.\r\n`);
      draw();
      return true;
    }
    async function submit() {
      if (running) return;
      const line = draft.join("");
      if (rejected(line)) return;
      draft = []; cursor = 0;
      index = history.length;
      term.write(`\r\x1b[2K${styled(`${time} ${scope} `)}${line}\r\n`);
      if (!line.trim()) { draw(); return; }
      if (history[history.length - 1] !== line) history.push(line);
      if (history.length > maxHistory) history.shift();
      index = history.length;
      const controller = new AbortController();
      setYaml(undefined); setViewYaml(false);
      running = controller;
      output = localTerminalOutput(line, text => term.write(text));
      setStatus("Running");
      try {
        const code = await runLocalCommand(session, token, line, controller.signal, (text, stream) => {
          if (running === controller) output?.append(text, stream);
        });
        if (running !== controller) return;
        setDescribeYaml(output.describe);
        setYaml(output.finish(code === 0));
        completed(code === 0 ? "success" : "failed", `Exited ${code}`);
      } catch (error) {
        if (running !== controller) return;
        output.finish(false);
        term.write(`${plainOutput(String(error))}\r\n`);
        completed("failed", "Failed");
      } finally {
        if (running === controller) { running = null; output = null; draw(); }
      }
    }
    async function complete() {
      const version = revision.current;
      const line = draft.join("");
      const offset = draft.slice(0, cursor).join("").length;
      let resources: string[] | undefined;
      const slot = nameSlot(line, offset);
      let names: string[] | undefined;
      if (slot) {
        const ns = slot.namespace ?? session.namespace;
        if (!session.context.trim() || !token || !ns || ns.length > 63 || !/^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(ns)) return;
        const request = new AbortController();
        pendingNames = request;
        try { names = await localObjectNames(session.context, ns, slot.resource, token, request.signal); } catch { return; }
        finally { if (pendingNames === request) pendingNames = undefined; }
        if (lifetime.signal.aborted || version !== revision.current || !visible.current) return;
      } else if (needsResourceCatalog(line, offset)) {
        if (!session.context.trim() || !token) return;
        catalog ??= localResourceCatalog(session.context, token, lifetime.signal).catch(error => {
          catalog = undefined; // A later Tab can retry discovery.
          throw error;
        });
        try { resources = await catalog; } catch { return; }
        if (lifetime.signal.aborted || version !== revision.current || !visible.current) return;
      }
      const result = completeLocalCommand(line, offset, resources, names, session.namespace);
      const next = plainLine(result.line);
      if (rejected(next)) return;
      draft = Array.from(next);
      cursor = Array.from(plainLine(result.line.slice(0, result.cursor))).length;
      if (result.options.length > 1) {
        const shown = result.options.slice(0, 24);
        const more = result.options.length - shown.length;
        term.write(`\r\n${shown.map(plainLine).join("  ")}${more ? `  … (+${more} more)` : ""}\r\n`);
      }
      draw();
    }
    const input = term.onData(data => {
      if (!visible.current) return;
      pendingNames?.abort();
      revision.current++;
      switch (data) {
        case "\x04":
          if (running) return;
          if (!draft.length) { close(session.id); return; }
          draft.splice(cursor, 1); break;
        case "\x03": interrupt(); return;
        case "\r": case "\n": void submit(); return;
        case "\x1b[A": recall(-1); break;
        case "\x1b[B": recall(1); break;
        case "\t": {
          if (running) return;
          void complete();
          return;
        }
        case "\x7f": case "\b": if (cursor) draft.splice(--cursor, 1); break;
        case "\x1b[3~": draft.splice(cursor, 1); break;
        case "\x1b[D": cursor = Math.max(0, cursor - 1); break;
        case "\x1b[C": cursor = Math.min(draft.length, cursor + 1); break;
        case "\x01": case "\x1b[H": cursor = 0; break;
        case "\x05": case "\x1b[F": cursor = draft.length; break;
        default: {
          if (data.startsWith("\x1b[200~") && data.endsWith("\x1b[201~")) data = data.slice(6, -6);
          else if (data.startsWith("\x1b")) return;
          const insert = plainLine(data);
          if (rejected(draft.slice(0, cursor).join("") + insert + draft.slice(cursor).join(""))) return;
          const chars = Array.from(insert);
          draft.splice(cursor, 0, ...chars);
          cursor += chars.length;
        }
      }
      draw();
    });
    draw();
    const fit = () => { if (visible.current) fitAddon.fit(); };
    const resized = term.onResize(draw);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fit);
    observer?.observe(node);
    window.addEventListener("resize", fit);
    controls.current = { focus() { fit(); term.focus(); }, interrupt };
    return () => {
      pendingNames?.abort();
      lifetime.abort();
      running?.abort(); running = null;
      controls.current = null;
      themeObserver.disconnect();
      observer?.disconnect();
      window.removeEventListener("resize", fit);
      input.dispose(); resized.dispose(); term.dispose();
    };
  }, [session, token, close]);
  useEffect(() => { if (active) controls.current?.focus(); }, [active, focusNonce, session, token]);

  return <Box aria-label={localLabel(session)} role="region" sx={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0, bgcolor: "var(--code-bg)" }}>
    <Box sx={{ display: "flex", alignItems: "center", gap: 1, px: 1 }}>
      <Typography variant="caption" sx={{ flex: 1 }}>Local API console · Type help for supported commands. Tab completes input; Enter runs it.</Typography>
      <Typography role="status" variant="caption">{status}</Typography>
      {yaml !== undefined && <AppButton onClick={() => setViewYaml(true)}>View YAML</AppButton>}
      {status === "Running" && <AppButton onClick={() => { controls.current?.interrupt(); controls.current?.focus(); }}>Interrupt (Ctrl+C)</AppButton>}
    </Box>
    {active && viewYaml && yaml !== undefined && <Dialog open fullWidth maxWidth="lg" aria-label="YAML output" onClose={() => { setViewYaml(false); setYaml(undefined); }}>
      <DialogTitle>{describeYaml ? "YAML output · resource fields only" : "YAML output"}</DialogTitle>
      <DialogContent sx={{ height: "65vh" }}><CodeBlock code={yaml} language="yaml" /></DialogContent>
      <DialogActions><AppButton onClick={() => { setViewYaml(false); setYaml(undefined); }}>Close</AppButton></DialogActions>
    </Dialog>}
    <Box ref={host} sx={{ flex: 1, minHeight: 0, overflow: "hidden" }} />
  </Box>;
}
