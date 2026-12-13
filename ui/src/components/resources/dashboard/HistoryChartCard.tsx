import React, { useCallback, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Box, Dialog, DialogContent, DialogTitle, IconButton, Paper, Tooltip, Typography } from "@mui/material";
import FullscreenOutlinedIcon from "@mui/icons-material/FullscreenOutlined";
import FullscreenExitOutlinedIcon from "@mui/icons-material/FullscreenExitOutlined";

export const HistoryPlotHeight = React.createContext(240);

function expandedHeight() {
  return Math.max(240, Math.round(window.innerHeight * 0.6));
}

export default function HistoryChartCard({ title, actions, timeControls, children }: {
  title: string; actions: React.ReactNode; timeControls: React.ReactNode; children: React.ReactNode;
}) {
  const titleId = React.useId();
  const [expanded, setExpanded] = useState(false);
  const [height, setHeight] = useState(240);
  React.useEffect(() => {
    if (!expanded) return;
    const resize = () => setHeight(expandedHeight());
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [expanded]);
  const inline = useRef<HTMLDivElement>(null);
  // Changing a portal's target remounts MUI X. Move only its stable host instead.
  const [host] = useState(() => document.createElement("div"));
  const attach = useCallback((dialog: HTMLDivElement | null) => {
    (dialog ?? inline.current)?.appendChild(host);
  }, [host]);
  const [attached, setAttached] = useState(false);
  React.useLayoutEffect(() => {
    // MUI X measures during mount, so its portal must already be in the document.
    attach(null);
    setAttached(true);
  }, [attach]);
  const close = () => setExpanded(false);
  return <Paper variant="outlined" sx={{ p: 1.25, minWidth: 0 }}>
    <Box component="header" aria-label={`${title} chart header`} sx={{ display: "flex", flexWrap: "wrap", gap: 1, alignItems: "center", minHeight: 40, boxSizing: "content-box", pt: 1, pb: 0.75 }}>
      <Typography variant="subtitle2" sx={{ flexShrink: 0 }}>{title}</Typography>
      {!expanded && actions}
      <Tooltip title="Expand chart">
        <IconButton size="small" aria-label={`Expand ${title} chart`} aria-haspopup="dialog" sx={{ ml: "auto" }}
          onClick={event => { event.currentTarget.focus(); setHeight(expandedHeight()); setExpanded(true); }}><FullscreenOutlinedIcon fontSize="small" /></IconButton>
      </Tooltip>
    </Box>
    <div ref={inline} />
    <HistoryPlotHeight.Provider value={expanded ? height : 240}>
      {attached && createPortal(<Box onKeyDown={event => {
        // Portal events follow the React tree, not the surrounding Dialog.
        if (expanded && event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing) {
          event.stopPropagation();
          close();
        }
      }}>{children}</Box>, host)}
    </HistoryPlotHeight.Provider>
    {expanded && <Dialog open onClose={close} aria-labelledby={titleId} maxWidth={false}
      slotProps={{ paper: { sx: { m: 1, width: "calc(100% - 16px)", height: "calc(100% - 16px)", maxHeight: "calc(100% - 16px)" } } }}>
      <DialogTitle id={`${titleId}-header`} sx={{ display: "flex", alignItems: "center", gap: 1, px: 2, py: 1 }}>
        <span id={titleId}>{title}</span>
        <Tooltip title="Restore chart">
          <IconButton autoFocus aria-label={`Restore ${title} chart`} sx={{ ml: "auto" }} onClick={close}><FullscreenExitOutlinedIcon /></IconButton>
        </Tooltip>
      </DialogTitle>
      <DialogContent className="kview-native-scrollbar" sx={{ px: 2 }}>
        <Box sx={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 1, py: 1 }}>{timeControls}{actions}</Box>
        <div ref={attach} />
      </DialogContent>
    </Dialog>}
  </Paper>;
}
