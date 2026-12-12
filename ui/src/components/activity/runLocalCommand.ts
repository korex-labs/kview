import type { LocalTerminal } from "./localTerminals";

// Bound an unterminated or malformed NDJSON frame independently of scrollback.
const maxFrame = 1024 * 1024;
export async function runLocalCommand(session: LocalTerminal, token: string, line: string,
  signal: AbortSignal, append: (text: string) => void): Promise<number> {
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
  function frame(raw: string): number | undefined {
    if (!raw.trim()) return;
    if (raw.length > maxFrame) throw new Error("Output frame too large");
    const item = JSON.parse(raw);
    if (item?.type === "exit" && Number.isInteger(item.code)) return item.code;
    if ((item?.type === "stdout" || item?.type === "stderr") && typeof item.text === "string") append(item.text);
    else throw new Error("Invalid console response");
  }
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (signal.aborted) break;
      const lines = (pending + decoder.decode(value, { stream: !done })).split("\n");
      pending = done ? "" : lines.pop()!;
      for (const raw of lines) {
        const code = frame(raw);
        if (code !== undefined) return code;
      }
      if (pending.length > maxFrame) throw new Error("Output frame too large");
      if (done) throw new Error("Stream ended before exit status");
    }
    throw new Error("Interrupted");
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
