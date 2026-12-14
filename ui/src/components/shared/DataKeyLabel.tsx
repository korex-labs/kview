import { Box, Chip, Typography } from "@mui/material";
import { monospaceSx } from "../../theme/sxTokens";
import { fmtBytes, valueOrDash } from "../../utils/format";

// Only key metadata belongs in a collapsed summary, never the value.
export default function DataKeyLabel({ name, type, sizeBytes }: { name: string; type?: string; sizeBytes?: number }) {
  return <Box component="span" sx={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 1, minWidth: 0, flex: 1, pr: 1 }}>
    <Typography component="span" variant="subtitle2" sx={{ ...monospaceSx, minWidth: 0, overflowWrap: "anywhere" }}>
      {valueOrDash(name)}
    </Typography>
    {type && <Chip component="span" size="small" label={type} />}
    {sizeBytes != null && <Chip component="span" size="small" sx={{ ml: "auto" }} label={fmtBytes(sizeBytes)} />}
  </Box>;
}
