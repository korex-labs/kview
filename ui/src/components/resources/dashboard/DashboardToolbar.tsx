import type { ReactNode, Ref } from "react";
import { Box, CircularProgress, Typography } from "@mui/material";

export function DashboardToolbar({ tab, children, headerRef }: { tab: string; children: ReactNode; headerRef?: Ref<HTMLElement> }) {
  return <Box component="header" ref={headerRef} aria-label={`${tab} toolbar`} sx={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 1 }}>
    {children}
  </Box>;
}

export function DashboardLoadingStatus({ tab, busy = true, children }: { tab: string; busy?: boolean; children: ReactNode }) {
  return <Box role="status" aria-label={`${tab} loading status`} sx={{ ml: "auto", display: "flex", alignItems: "center", gap: 1, minWidth: 0 }}>
    {busy && <CircularProgress size={18} aria-hidden="true" sx={{ flexShrink: 0 }} />}
    <Typography variant="body2" color="text.secondary">{children}</Typography>
  </Box>;
}
