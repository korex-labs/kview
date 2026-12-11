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
  const stop = useCallback(() => {
    for (const [name, socket] of sockets.current) {
      sockets.current.set(name, null);
      socket?.close();
    }
  }, []);
  const read = useCallback((container: string) => {
    if (!uid) return;
    const qs = new URLSearchParams({ context, uid, container, previous: previous ? "1" : "0",
      follow: !previous && follow.current ? "1" : "0", tail: String(tail) });
    let socket: WebSocket;
    try {
      socket = new WebSocket(wsURL(`${base}?${qs}`, token));
    } catch {
      sockets.current.set(container, null);
      setNotices(old => new Map(old).set(container, { severity: "error", message: "Could not open the log connection." }));
      return;
    }
    sockets.current.set(container, socket);
    function finish(severity: LogStreamNotice["severity"], message: string, close: boolean) {
      if (sockets.current.get(container) !== socket) return;
      sockets.current.set(container, null);
      if (close) socket.close();
      setNotices(old => new Map(old).set(container, { severity, message }));
    }
    socket.onmessage = event => {
      if (sockets.current.get(container) !== socket) return;
      const chunk = String(event.data ?? "");
      const control = parseLogStreamControlMessage(chunk);
      if (control) {
        if (control.type === "error") finish("error", `Log stream failed: ${control.message || "Unknown error."}`, true);
        return;
      }
      const rows = chunk.split("\n").filter(Boolean).map(text => ({ container, text }));
      setLines(old => [...old, ...rows].slice(-5000));
    };
    socket.onerror = () => finish("error", "Log stream connection failed. The browser could not keep the WebSocket open.", true);
    socket.onclose = event => finish(event.wasClean ? "info" : "warning", event.wasClean
      ? previous ? "Previous container logs loaded." : "Log stream ended."
      : "Log stream closed unexpectedly. Retry to reconnect.", false);
  }, [base, context, uid, token, previous, tail, follow]);

  useEffect(() => {
    setLines([]);
    setNotices(new Map());
    const sessions = sockets.current;
    return () => { stop(); sessions.clear(); };
  }, [read, stop]);
  useEffect(() => {
    if (!uid) return;
    for (const [name, socket] of sockets.current) {
      if (selected.includes(name)) continue;
      sockets.current.delete(name);
      socket?.close();
    }
    setLines(old => old.filter(row => selected.includes(row.container)));
    setNotices(old => new Map([...old].filter(([name]) => selected.includes(name))));
    selected.forEach(name => { if (!sockets.current.has(name)) read(name); });
  }, [read, selected, uid]);

  function restart(names: string[]) {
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
