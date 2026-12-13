import React, { useCallback, useEffect, useRef } from "react";
import { Box, Typography } from "@mui/material";
import CloseIcon from "@mui/icons-material/Close";
import { AppIconButton } from "../shared/AppActions";
import { createActivityXterm } from "./activityXterm";
import { useKeyboardControls } from "../../keyboard/KeyboardProvider";

type SessionSummary = {
  id: string;
  title: string;
  status: string;
  targetNamespace?: string;
  targetResource?: string;
  targetContainer?: string;
  metadata?: Record<string, string>;
};

type Props = {
  id: string;
  token: string;
  session?: SessionSummary;
  onClose?: () => void;
  active?: boolean;
  focusNonce?: number;
};

export default function TerminalSessionView({
  id,
  token,
  session,
  onClose,
  active = true,
  focusNonce = 0,
}: Props) {
  const { requestKeyboardFocus } = useKeyboardControls();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const activeRef = useRef(active);
  const requestFocusRef = useRef(requestKeyboardFocus);
  const focusRef = useRef<(() => boolean) | null>(null);
  const socketRef = useRef<WebSocket | null>(null);
  const closeTimer = useRef<number | undefined>(undefined);

  React.useLayoutEffect(() => {
    activeRef.current = active;
    requestFocusRef.current = requestKeyboardFocus;
  }, [active, requestKeyboardFocus]);

  React.useLayoutEffect(() => {
    const { term, fitAddon } = createActivityXterm();
    let disposed = false;
    const focusTerminal = () => {
      if (disposed || !activeRef.current) return false;
      fitAddon.fit();
      term.focus();
      const input = containerRef.current?.querySelector<HTMLTextAreaElement>(".xterm-helper-textarea");
      input?.focus();
      return document.activeElement === input;
    };
    focusRef.current = focusTerminal;
    let lastSentSize = { cols: 0, rows: 0 };

    const sendResize = () => {
      if (disposed) return;
      const cols = term.cols;
      const rows = term.rows;
      if (cols <= 0 || rows <= 0) return;
      if (lastSentSize.cols === cols && lastSentSize.rows === rows) return;
      if (ws.readyState !== WebSocket.OPEN) return;
      ws.send(JSON.stringify({ type: "resize", cols, rows }));
      lastSentSize = { cols, rows };
    };

    const tryFit = () => {
      if (disposed) return;
      fitAddon.fit();
      sendResize();
    };

    let initialFrame: number | undefined;
    if (containerRef.current) {
      term.open(containerRef.current);
      initialFrame = window.requestAnimationFrame(() => {
        tryFit();
        if (!disposed && activeRef.current) requestFocusRef.current({ id: "terminal.session", focus: focusTerminal });
      });
    }

    // WebSocket: token in query only (browser WS API cannot set Authorization header).
    const loc = window.location;
    const protocol = loc.protocol === "https:" ? "wss:" : "ws:";
    const url =
      protocol +
      "//" +
      loc.host +
      `/api/sessions/${encodeURIComponent(id)}/terminal/ws?token=` +
      encodeURIComponent(token);

    const ws = new WebSocket(url);
    socketRef.current = ws;

    ws.onopen = () => {
      if (disposed) return;
      sendResize();
      term.writeln("\x1b[32m[connected]\x1b[0m");
    };

    ws.onmessage = (ev) => {
      if (disposed) return;
      if (typeof ev.data === "string") {
        term.write(ev.data);
      } else if (ev.data instanceof Blob) {
        ev.data.text().then((text) => {
          if (!disposed) term.write(text);
        }).catch(() => {
          if (!disposed) term.writeln("[error reading terminal output]");
        });
      }
    };

    ws.onclose = () => {
      if (!disposed) term.writeln("\r\n\x1b[33m[disconnected]\x1b[0m");
    };

    ws.onerror = () => {
      if (!disposed) term.writeln("\r\n\x1b[31m[error]\x1b[0m");
    };

    const disposable = term.onData((data) => {
      if (!disposed && ws.readyState === WebSocket.OPEN) {
        ws.send(new TextEncoder().encode(data));
      }
    });
    const resizeDisposable = term.onResize(() => {
      sendResize();
    });

    const onResize = () => {
      tryFit();
    };
    window.addEventListener("resize", onResize);

    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(tryFit) : null;
    if (containerRef.current) observer?.observe(containerRef.current);

    return () => {
      disposed = true;
      focusRef.current = null;
      socketRef.current = null;
      window.clearTimeout(closeTimer.current);
      closeTimer.current = undefined;
      if (initialFrame !== undefined) window.cancelAnimationFrame(initialFrame);
      disposable.dispose();
      resizeDisposable.dispose();
      window.removeEventListener("resize", onResize);
      observer?.disconnect();
      ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
      if (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN) ws.close();
      term.dispose();
    };
  }, [id, token]);

  useEffect(() => {
    const focus = focusRef.current;
    if (active && focus) requestFocusRef.current({ id: "terminal.session.active", focus });
  }, [active, focusNonce, id, token]);

  const closeTerminal = useCallback(() => {
    if (!onClose || closeTimer.current !== undefined) return;
    const socket = socketRef.current;
    if (session?.metadata?.terminalKind === "pod-debug" && socket?.readyState === WebSocket.OPEN) {
      socket.send(new TextEncoder().encode("exit\r"));
      closeTimer.current = window.setTimeout(() => {
        if (socketRef.current !== socket) return;
        closeTimer.current = undefined;
        onClose();
      }, 150);
      return;
    }
    onClose();
  }, [onClose, session?.metadata?.terminalKind]);

  React.useLayoutEffect(() => {
    const socket = socketRef.current;
    const handleCloseRequest = (event: Event) => {
      if (!socket || socket !== socketRef.current) return;
      const closeEvent = event as CustomEvent<{ id?: string }>;
      if (closeEvent.detail?.id === id) closeTerminal();
    };
    window.addEventListener("kview-terminal-close-request", handleCloseRequest);
    return () => window.removeEventListener("kview-terminal-close-request", handleCloseRequest);
  }, [closeTerminal, id, token]);

  return (
    <Box
      sx={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        borderRadius: 1,
        border: "1px solid var(--border-subtle)",
        bgcolor: "var(--code-bg)",
      }}
    >
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          px: 1,
          py: 0.5,
          borderBottom: "1px solid var(--border-subtle)",
        }}
      >
        <Typography variant="caption" sx={{ fontWeight: 500 }}>
          {session?.targetNamespace || "-"} / {session?.targetResource || "-"} / {session?.targetContainer || "-"}
        </Typography>
        {onClose && (
          <AppIconButton tooltip="Close terminal" label="Close terminal" onClick={closeTerminal}>
            <CloseIcon fontSize="small" />
          </AppIconButton>
        )}
      </Box>
      <Box
        ref={containerRef}
        sx={{
          flex: 1,
          overflow: "hidden",
          "& .xterm": {
            fontFamily: "monospace",
            fontSize: "0.75rem",
          },
          "& .xterm-viewport": {
            overflowY: "auto !important",
            overflowX: "hidden !important",
          },
        }}
        tabIndex={0}
        onClick={() => {
          focusRef.current?.();
        }}
        onMouseDown={() => {
          focusRef.current?.();
        }}
      />
    </Box>
  );
}
