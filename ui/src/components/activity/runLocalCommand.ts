import type { LocalTerminal } from "./localTerminals";
import { commandLimitMessage, commandTooLong } from "./runLocalCommandLimits";

// Bound an unterminated or malformed NDJSON frame independently of scrollback.
const maxFrame = 1024 * 1024;
export async function runLocalCommand(session: LocalTerminal, token: string, line: string,
  signal: AbortSignal, append: (text: string, stream?: "stdout" | "stderr") => void): Promise<number> {
  if (commandTooLong(line)) throw new Error(commandLimitMessage);
  const res = await fetch("/api/console/run", {
    method: "POST", cache: "no-store", signal,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "X-Kview-Context": session.context },
    body: JSON.stringify({ namespace: session.namespace, line }),
  });
  if (!res.ok) throw new Error(`Request failed (HTTP ${res.status})`);
  if (!res.body) throw new Error("Missing output stream");
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  let pendingBytes = 0;
  function frame(raw: string): number | undefined {
    if (!raw.trim()) return;
    const item = JSON.parse(raw);
    if (item?.type === "exit" && Number.isInteger(item.code)) return item.code;
    if ((item?.type === "stdout" || item?.type === "stderr") && typeof item.text === "string") append(item.text, item.type);
    else throw new Error("Invalid console response");
  }
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (signal.aborted) break;
      if (done) {
        const code = frame(pending + decoder.decode());
        if (code !== undefined) return code;
        throw new Error("Stream ended before exit status");
      }
      // LF cannot occur inside a UTF-8 rune or an escaped JSON string. Consume
      // each line separately: a single network read may contain many MiB.
      for (let start = 0; start < value.length;) {
        if (signal.aborted) throw new Error("Interrupted");
        const lf = value.indexOf(10, start);
        const end = lf < 0 ? value.length : lf;
        pendingBytes += end - start;
        if (pendingBytes > maxFrame) throw new Error("Output frame too large");
        pending += decoder.decode(value.subarray(start, end), { stream: lf < 0 });
        if (lf < 0) break;
        const code = frame(pending);
        if (code !== undefined) return code;
        pending = "";
        pendingBytes = 0;
        start = lf + 1;
      }
    }
    throw new Error("Interrupted");
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
