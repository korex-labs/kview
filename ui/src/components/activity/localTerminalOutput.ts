// Remove terminal controls before mixing remote text with our own fixed styles.
// Stripping the introducers per chunk also neutralizes split escape sequences.
export const plainOutput = (text: string) => text.replace(/(?![\n\t])\p{Cc}/gu, "");
export const plainLine = (text: string) => text.replace(/\r\n|[\r\n\t]/g, " ").replace(/\p{Cc}/gu, "");

// Only recognize simple, default-format get invocations. Unknown arguments,
// output formats, watches and no-headers all take the plain streaming path.
const simpleGet = /^(?:k|kubectl)\s+(?:get|list)\s+[a-z0-9][a-z0-9./-]*(?:\s+(?:-A|--all-namespaces|[a-z0-9][a-z0-9.-]*))*$/;
const header = /^(?:NAMESPACE[ \t]+)?NAME(?:[ \t]+[A-Z][A-Z0-9()/%._-]*)+[ \t]*$/;

export function localTerminalOutput(command: string, write: (text: string) => void) {
  let first = simpleGet.test(command.trim());
  let pending = "";
  let atLineStart = true;
  function flush() {
    if (pending) write(pending);
    pending = "";
    first = false;
  }
  return {
    append(raw: string) {
      const text = plainOutput(raw);
      if (!text) return;
      atLineStart = text.endsWith("\n");
      if (!first) { write(text); return; }
      const end = text.indexOf("\n");
      const length = pending.length + (end === -1 ? text.length : end);
      if (length > 512) { flush(); write(text); return; }
      pending += end === -1 ? text : text.slice(0, end);
      if (end === -1) {
        // Don't delay a diagnostic or non-table result waiting for a newline.
        if (!("NAMESPACE".startsWith(pending) || "NAME".startsWith(pending) || /^(?:NAME|NAMESPACE)[ \t]/.test(pending))) flush();
        return;
      }
      const row = header.test(pending) ? `\x1b[1m${pending}\x1b[0m` : pending;
      pending = "";
      first = false;
      write(row + text.slice(end));
    },
    finish() { flush(); if (!atLineStart) write("\r\n"); },
  };
}
