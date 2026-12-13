import { useCallback, useEffect, useRef, useState } from "react";

export const liveContainerLimit = 8;
export type PodLogEntry = { container: string; text: string };

type LogStreamNotice = {
  severity: "info" | "warning" | "error";
  message: string;
};

type LogStreamControlMessage = {
  __kviewLogStream?: boolean;
  type?: string;
  message?: string;
};

// WebSocket URLs use query token: browser WebSocket API cannot set Authorization header.
function wsURL(path: string, token: string) {
  const u = new URL(window.location.href);
  const proto = u.protocol === "https:" ? "wss:" : "ws:";
  const sep = path.includes("?") ? "&" : "?";
  return `${proto}//${u.host}${path}${sep}token=${encodeURIComponent(token)}`;
}

function parseLogStreamControlMessage(raw: string): LogStreamControlMessage | null {
  const s = raw.trim();
  if (!s.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(s) as LogStreamControlMessage;
    if (parsed && parsed.__kviewLogStream === true && typeof parsed.type === "string") {
      return parsed;
    }
  } catch {
    return null;
  }
  return null;
}

// A finished source stays in the map until deselected or explicitly retried.
// This prevents a sibling selection edit from replaying a completed stream.
export function usePodLogStreams(base: string, context: string, uid: string, token: string,
  selected: string[], previous: boolean, tail: number, follow: React.RefObject<boolean>) {
  const sockets = useRef(new Map<string, WebSocket | null>());
  const [lines, setLines] = useState<PodLogEntry[]>([]);
  const [notices, setNotices] = useState(new Map<string, LogStreamNotice>());
  // Keep sparse streams immediate. Coalesce bursts across sources in arrival order.
  const pending = useRef<PodLogEntry[]>([]);
  const timer = useRef<number | undefined>(undefined);
  const burst = useRef(0);
  const flush = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    burst.current = 0;
    const batch = pending.current;
    pending.current = [];
    if (batch.length) setLines(old => [...old, ...batch].slice(-5000));
  }, []);
  const stop = useCallback(() => {
    flush();
    for (const [name, socket] of sockets.current) {
      sockets.current.set(name, null);
      socket?.close();
    }
  }, [flush]);
  const read = useCallback((container: string) => {
    if (!uid) return;
    const qs = new URLSearchParams({ context, uid, container, framing: "binary", previous: previous ? "1" : "0",
      follow: !previous && follow.current ? "1" : "0", tail: String(tail) });
    let socket: WebSocket;
    try {
      socket = new WebSocket(wsURL(`${base}?${qs}`, token));
      socket.binaryType = "arraybuffer";
    } catch {
      sockets.current.set(container, null);
      setNotices(old => new Map(old).set(container, { severity: "error", message: "Could not open the log connection." }));
      return;
    }
    sockets.current.set(container, socket);
    function finish(severity: LogStreamNotice["severity"], message: string, close: boolean) {
      if (sockets.current.get(container) !== socket) return;
      sockets.current.set(container, null);
      flush();
      if (close) socket.close();
      setNotices(old => new Map(old).set(container, { severity, message }));
    }
    const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
    socket.onmessage = event => {
      if (sockets.current.get(container) !== socket) return;
      if (typeof event.data === "string") {
        const control = parseLogStreamControlMessage(event.data);
        finish("error", control?.type === "error"
          ? `Log stream failed: ${control.message || "Unknown error."}`
          : "Unexpected log protocol. Reload kview.", true);
        return;
      }
      const chunk = decoder.decode(event.data);
      const rows = chunk.split("\n").filter(Boolean).map(text => ({ container, text }));
      if (!rows.length) return;
      if (timer.current === undefined) timer.current = window.setTimeout(flush, 16);
      if (++burst.current <= 4) {
        setLines(old => [...old, ...rows].slice(-5000));
      } else {
        for (const row of rows) {
          pending.current.push(row);
          if (pending.current.length >= 256) {
            const batch = pending.current;
            pending.current = [];
            setLines(old => [...old, ...batch].slice(-5000));
          }
        }
      }
    };
    socket.onerror = () => finish("error", "Log stream connection failed. The browser could not keep the WebSocket open.", true);
    socket.onclose = event => finish(event.wasClean ? "info" : "warning", event.wasClean
      ? previous ? "Previous container logs loaded." : "Log stream ended."
      : "Log stream closed unexpectedly. Retry to reconnect.", false);
  }, [base, context, uid, token, previous, tail, follow, flush]);

  useEffect(() => {
    setLines([]);
    setNotices(new Map());
    const sessions = sockets.current;
    return () => { pending.current = []; stop(); sessions.clear(); };
  }, [read, stop]);
  useEffect(() => {
    if (!uid) return;
    for (const [name, socket] of sockets.current) {
      if (selected.includes(name)) continue;
      sockets.current.delete(name);
      socket?.close();
    }
    pending.current = pending.current.filter(row => selected.includes(row.container));
    setLines(old => old.filter(row => selected.includes(row.container)));
    setNotices(old => new Map([...old].filter(([name]) => selected.includes(name))));
    selected.forEach(name => { if (!sockets.current.has(name)) read(name); });
  }, [read, selected, uid]);

  function restart(names: string[]) {
    pending.current = pending.current.filter(row => !names.includes(row.container));
    setLines(old => old.filter(row => !names.includes(row.container)));
    setNotices(old => new Map([...old].filter(([name]) => !names.includes(name))));
    for (const name of names) {
      const socket = sockets.current.get(name);
      sockets.current.delete(name);
      socket?.close();
      read(name);
    }
  }
  return { lines, notices, restart, stop };
}
