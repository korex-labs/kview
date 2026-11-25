import React from "react";
import { Box, Chip } from "@mui/material";
import KeyValueChip from "../../shared/KeyValueChip";
import StatusChip from "../../shared/StatusChip";
import { selectorText, statusCurrency, type Budget } from "./budgetApi";

export function BudgetSelector({ selector }: { selector: Budget["selector"] | undefined }) {
  const labels = Object.entries(selector?.matchLabels ?? {});
  const expressions = selector?.matchExpressions ?? [];
  if (!labels.length && !expressions.length) return <>{selectorText(selector)}</>;
  return <Box sx={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 0.5 }}>
    {labels.map(([key, value]) => <KeyValueChip key={key} chipKey={key} value={value} />)}
    {expressions.map((expression, index) => <Chip key={index} size="small" variant="outlined" label={selectorText({ matchExpressions: [expression] })} />)}
  </Box>;
}

export function BudgetStatus({ item }: { item: Budget }) {
  const status = statusCurrency(item);
  return <StatusChip label={status} color={status === "Current" ? "success" : status === "Stale" ? "warning" : "default"} />;
}
