import { shellFooterHeight } from "../layout/shellMetrics";
import { overflowOnlyTabsProps } from "../../theme/tabTokens";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Box, Tabs, Tab, Tooltip, Typography } from "@mui/material";
import FullscreenOutlinedIcon from "@mui/icons-material/FullscreenOutlined";
import FullscreenExitOutlinedIcon from "@mui/icons-material/FullscreenExitOutlined";
import ExpandLessIcon from "@mui/icons-material/ExpandLess";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import ActivityTabs from "./ActivityTabs";
import {
  FOCUS_LOGS_TAB_EVENT,
  FOCUS_ACTIVITY_PANEL_TAB_EVENT,
  FOCUS_PORT_FORWARDS_TAB_EVENT,
  OPEN_TERMINAL_SESSION_EVENT,
  TOGGLE_ACTIVITY_PANEL_EVENT,
  type FocusActivityPanelTabEventDetail,
  type OpenTerminalSessionEventDetail,
} from "../../activityEvents";
import { useConnectionState } from "../../connectionState";
import { AppIconButton } from "../shared/AppActions";

type Props = {
  token: string;
  covered?: boolean;
  initialOpen?: boolean;
  initialHeight?: number;
  onOpenChange?: (open: boolean) => void;
  onHeightChange?: (height: number) => void;
};

const MIN_PANEL_HEIGHT = 160;
const MAX_PANEL_HEIGHT = 630;
const HEADER_HEIGHT = 28;

function clampPanelHeight(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 230;
  return Math.min(MAX_PANEL_HEIGHT, Math.max(MIN_PANEL_HEIGHT, value));
}

export default function ActivityPanel({
  token,
  covered = false,
  initialOpen = true,
  initialHeight,
  onOpenChange,
  onHeightChange,
}: Props) {
  const { backendHealth, clusterHealth, cluster } = useConnectionState();
  const effectiveClusterHealth = backendHealth === "healthy" && clusterHealth === "healthy" ? "healthy" : "unhealthy";
  const [mode, setMode] = useState<"collapsed" | "docked" | "maximized">(initialOpen ? "docked" : "collapsed");
  const open = mode !== "collapsed";
  const maximized = mode === "maximized";
  const fullscreenLabel = maximized ? "Restore activity panel" : "Maximize activity panel";
  const fullscreenButton = useRef<HTMLButtonElement | null>(null);
  const header = useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    if (!maximized && fullscreenButton.current) {
      if (!covered) {
        const target = open ? fullscreenButton.current : header.current?.querySelector<HTMLButtonElement>("[data-testid='activity-panel-toggle']");
        target?.focus({ preventScroll: true });
      }
      fullscreenButton.current = null;
    }
  }, [covered, maximized, open]);
  const [tab, setTab] = useState(0);
  const [height, setHeight] = useState(() => clampPanelHeight(initialHeight));
  const [dragging, setDragging] = useState(false);
  const [requestedTerminalId, setRequestedTerminalId] = useState<string | null>(null);
  const [requestKey, setRequestKey] = useState(0);
  const didMountRef = useRef(false);
  const didMountHeightRef = useRef(false);
  const [tabCounts, setTabCounts] = useState({
    activities: 0,
    dataplaneWork: 0,
    terminals: 0,
    portForwards: 0,
  });

  const previousTerminalCount = useRef(0);
  useEffect(() => {
    if (previousTerminalCount.current > 0 && tabCounts.terminals === 0 && tab === 2 && !covered) setMode("collapsed");
    previousTerminalCount.current = tabCounts.terminals;
  }, [tabCounts.terminals, tab, covered]);

  const updateOpen = useCallback((next: boolean | ((prev: boolean) => boolean)) => {
    setMode(prev => {
      const shouldOpen = typeof next === "function" ? next(prev !== "collapsed") : next;
      return shouldOpen ? (prev === "collapsed" ? "docked" : prev) : "collapsed";
    });
  }, []);

  useEffect(() => {
    if (!didMountRef.current) {
      didMountRef.current = true;
      return;
    }
    onOpenChange?.(open);
  }, [onOpenChange, open]);

  useEffect(() => {
    if (!didMountHeightRef.current) {
      didMountHeightRef.current = true;
      return;
    }
    onHeightChange?.(height);
  }, [height, onHeightChange]);

  useEffect(() => {
    const offset = `${shellFooterHeight + (open ? height + 5 : 0)}px`;
    document.documentElement.style.setProperty("--bottom-panel-offset", offset);
  }, [open, height]);

  useEffect(() => {
    if (!dragging) return;

    const onMove = (e: MouseEvent) => {
      const available = window.innerHeight - e.clientY;
      const next = Math.min(
        MAX_PANEL_HEIGHT,
        Math.max(MIN_PANEL_HEIGHT, available - 0) // panel is anchored to bottom
      );
      setHeight(next);
    };

    const onUp = () => {
      setDragging(false);
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [dragging]);

  useEffect(() => {
    const onOpenTerminal = (event: Event) => {
      const custom = event as CustomEvent<OpenTerminalSessionEventDetail>;
      const sessionId = custom.detail?.sessionId;
      if (!sessionId) return;
      setRequestedTerminalId(sessionId);
      setRequestKey((v) => v + 1);
      updateOpen(true);
      setTab(2);
    };
    window.addEventListener(OPEN_TERMINAL_SESSION_EVENT, onOpenTerminal as EventListener);
    return () => {
      window.removeEventListener(OPEN_TERMINAL_SESSION_EVENT, onOpenTerminal as EventListener);
    };
  }, [updateOpen]);

  useEffect(() => {
    const onFocusPortForwards = () => {
      setRequestedTerminalId(null);
      setRequestKey((v) => v + 1);
      updateOpen(true);
      setTab(3);
    };
    window.addEventListener(FOCUS_PORT_FORWARDS_TAB_EVENT, onFocusPortForwards);
    return () => {
      window.removeEventListener(FOCUS_PORT_FORWARDS_TAB_EVENT, onFocusPortForwards);
    };
  }, [updateOpen]);

  useEffect(() => {
    const onFocusLogs = () => {
      updateOpen(true);
      setTab(4);
    };
    window.addEventListener(FOCUS_LOGS_TAB_EVENT, onFocusLogs);
    return () => {
      window.removeEventListener(FOCUS_LOGS_TAB_EVENT, onFocusLogs);
    };
  }, [updateOpen]);

  useEffect(() => {
    const onTogglePanel = () => updateOpen((v) => !v);
    const onFocusActivityTab = (event: Event) => {
      const custom = event as CustomEvent<FocusActivityPanelTabEventDetail>;
      const nextTab = custom.detail?.tab;
      if (typeof nextTab !== "number" || nextTab < 0 || nextTab > 4) return;
      updateOpen(true);
      setTab(nextTab);
    };
    window.addEventListener(TOGGLE_ACTIVITY_PANEL_EVENT, onTogglePanel);
    window.addEventListener(FOCUS_ACTIVITY_PANEL_TAB_EVENT, onFocusActivityTab as EventListener);
    return () => {
      window.removeEventListener(TOGGLE_ACTIVITY_PANEL_EVENT, onTogglePanel);
      window.removeEventListener(FOCUS_ACTIVITY_PANEL_TAB_EVENT, onFocusActivityTab as EventListener);
    };
  }, [updateOpen]);

  return (
    <Box
      data-testid="activity-panel"
      onKeyDown={(event) => {
        if (!maximized || covered || event.key !== "Escape" || event.defaultPrevented) return;
        const target = event.target;
        // Portaled menus/dialogs bubble through React, not through the panel DOM.
        if (!(target instanceof Element) || !event.currentTarget.contains(target) ||
            target.closest('[role="dialog"], [role="menu"], [role="listbox"], .MuiModal-root')) return;
        event.stopPropagation(); // Do not dismiss a resource drawer behind the panel.
        if (target.closest('input, textarea, select, [contenteditable="true"], .xterm')) return;
        event.preventDefault();
        setMode("docked");
      }}
      sx={{
        position: "fixed",
        // Align with main content area, not covering the permanent sidebar.
        left: maximized ? 0 : 320,
        top: maximized ? 0 : undefined,
        display: "flex",
        flexDirection: "column",
        right: 0,
        bottom: 0,
        borderTop: "1px solid var(--border-subtle)",
        bgcolor: "var(--bg-elevated)",
        color: "var(--text-primary)",
        // Keep the panel above drawers and main content.
        zIndex: covered ? 1100 : (theme) => theme.zIndex.modal - 2,
      }}
    >
      {open && !maximized && (
        <Box
          sx={{
            height: 5,
            cursor: "ns-resize",
            "&:hover": { bgcolor: "action.hover" },
          }}
          onMouseDown={() => setDragging(true)}
        />
      )}
      <Box
        ref={header}
        onDoubleClick={() => updateOpen((v) => !v)}
        sx={{
          display: "flex",
          alignItems: "center",
          px: 1,
          height: shellFooterHeight - 1,
          boxSizing: "border-box",
          flexShrink: 0,
          borderBottom: open ? "1px solid var(--border-subtle)" : "none",
          bgcolor: "var(--bg-primary)",
          backdropFilter: "blur(10px)",
          boxShadow: 2,
          displayPrint: "none",
        }}
      >
        <Tabs
          {...overflowOnlyTabsProps}
          aria-label="Activity sections"
          value={tab}
          onChange={(_, v) => {
            setTab(v);
            updateOpen(true);
          }}
          sx={{ minWidth: 0, flexShrink: 1, minHeight: HEADER_HEIGHT, "& .MuiTab-root": { minHeight: HEADER_HEIGHT, py: 0, textTransform: "none" } }}
        >
          <Tab label={<TabLabel label="Activities" count={tabCounts.activities} />} />
          <Tab label={<TabLabel label="Work" count={tabCounts.dataplaneWork} />} />
          <Tab label={<TabLabel label="Terminals" count={tabCounts.terminals} />} />
          <Tab label={<TabLabel label="Port forwards" count={tabCounts.portForwards} />} />
          <Tab label="Logs" />
        </Tabs>
        <Box sx={{ flexGrow: 1 }} />
        <Tooltip
          title={`Backend: ${backendHealth}. Cluster: ${effectiveClusterHealth}${cluster?.message ? ` (${cluster.message})` : ""}`}
        >
          <Box
            sx={{
              display: "flex",
              alignItems: "center",
              gap: 1,
              mr: 1,
              minWidth: 40,
              flex: "0 1 720px",
              justifyContent: "flex-end",
            }}
          >
            <Typography
              variant="caption"
              color="text.secondary"
              noWrap
              sx={{
                display: { xs: "none", md: "block" },
                minWidth: 0,
                flex: 1,
                maxWidth: { md: 380, lg: 520, xl: 680 },
                textAlign: "right",
              }}
            >
              {cluster?.context || "no context"}
              {cluster?.cluster ? ` / ${cluster.cluster}` : ""}
              {cluster?.authInfo ? ` / ${cluster.authInfo}` : ""}
            </Typography>
            <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, flexShrink: 0 }}>
              <StatusDot ok={backendHealth === "healthy"} label="Backend" />
              <StatusDot ok={effectiveClusterHealth === "healthy"} label="Cluster" />
            </Box>
          </Box>
        </Tooltip>
        {open && (
          <AppIconButton
            describeChild
            tooltip={maximized ? "Return the activity panel to the bottom of the window" : "Expand the activity panel to fill the window"}
            label={fullscreenLabel}
            aria-pressed={maximized}
            onClick={(event) => {
              fullscreenButton.current = event.currentTarget;
              setDragging(false);
              setMode(maximized ? "docked" : "maximized");
            }}
            onDoubleClick={(event) => event.stopPropagation()}
          >
            {maximized ? <FullscreenExitOutlinedIcon fontSize="small" /> : <FullscreenOutlinedIcon fontSize="small" />}
          </AppIconButton>
        )}
        <AppIconButton
          tooltip={open ? "Collapse activity panel" : "Expand activity panel"}
          label={open ? "Collapse activity panel" : "Expand activity panel"}
          data-testid="activity-panel-toggle"
          onClick={() => updateOpen((v) => !v)}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          {open ? <ExpandMoreIcon fontSize="small" /> : <ExpandLessIcon fontSize="small" />}
        </AppIconButton>
      </Box>
      <Box
        sx={{
          height: maximized ? undefined : open ? height : 0,
          flex: maximized ? 1 : undefined,
          px: 0,
          py: 0,
          display: "flex",
          flexDirection: "column",
          minHeight: 0,
          overflow: "hidden",
          visibility: open ? "visible" : "hidden",
          pointerEvents: open ? "auto" : "none",
        }}
      >
        <ActivityTabs
          panelOpen={open && !covered}
          tab={tab}
          token={token}
          requestedTerminalId={requestedTerminalId}
          requestedTerminalRequestKey={requestKey}
          onCountsChange={setTabCounts}
        />
      </Box>
    </Box>
  );
}

function TabLabel({ label, count }: { label: string; count: number }) {
  return (
    <Box sx={{ display: "inline-flex", alignItems: "center", gap: 0.75 }}>
      <Box component="span">{label}</Box>
      <Box
        component="span"
        sx={{
          minWidth: 18,
          height: 18,
          px: 0.65,
          borderRadius: 9,
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          bgcolor: count > 0 ? "action.selected" : "transparent",
          color: count > 0 ? "text.primary" : "text.disabled",
          fontSize: "0.72rem",
          lineHeight: 1,
          fontVariantNumeric: "tabular-nums",
        }}
      >
        {count}
      </Box>
    </Box>
  );
}

function StatusDot({ ok, label }: { ok: boolean; label: string }) {
  return (
    <Box
      component="span"
      aria-label={`${label} ${ok ? "connected" : "disconnected"}`}
      sx={{
        width: 9,
        height: 9,
        borderRadius: "50%",
        bgcolor: ok ? "success.main" : "error.main",
        boxShadow: ok ? "0 0 0 2px var(--chip-success-border)" : "0 0 0 2px var(--chip-error-border)",
        flexShrink: 0,
      }}
    />
  );
}
