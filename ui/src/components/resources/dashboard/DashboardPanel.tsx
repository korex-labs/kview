import { Box, Typography } from "@mui/material";
import InfoHint from "../../shared/InfoHint";

export const dashboardCardSx = { p: 1.5, minWidth: 0 };
export const dashboardPanelSectionSx = {
  border: "1px solid var(--panel-border)",
  borderRadius: 1,
  p: 1.25,
  backgroundColor: "transparent",
};

export function PanelTitle({ title, hint }: { title: string; hint?: string }) {
  return <>
    <Typography variant="subtitle2" color="primary" sx={{ fontWeight: 600, flexShrink: 0 }}>
      {title}
    </Typography>
    {hint && <InfoHint title={hint} />}
  </>;
}

export function DataplaneTitle(props: { title: string; hint?: string }) {
  return <Box sx={{ display: "flex", alignItems: "center", gap: 0.5, mb: 1 }}>
    <PanelTitle {...props} />
  </Box>;
}
