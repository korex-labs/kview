import { Box, Paper, Skeleton, Table, TableBody, TableCell, TableContainer, TableHead, TableRow } from "@mui/material";

import MetricCard from "../../shared/MetricCard";

const columns = ["Status", "Kind", "Resource", "Details", "First seen", "Last verified"];

export default function DashboardSignalsPlaceholder({ metricsUsable, busy }: { metricsUsable: boolean; busy: boolean }) {
  const cards = ["Signals", "Pod failure signals", "Workload warnings", "Quota pressure"];
  if (metricsUsable) cards.push("Container near limit", "Node resource pressure");
  return <Box aria-label="Signals preview" role="region" aria-busy={busy} sx={{ display: "grid", gap: 2 }}>
    <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1 }}>
      {cards.map(label => <MetricCard key={label} label={label}
        value={<Skeleton aria-hidden="true" animation={false} width={36} />} />)}
    </Box>
    <TableContainer component={Paper} variant="outlined">
      <Table size="small" aria-label="Signals triage">
        <TableHead><TableRow>{columns.map(label => <TableCell key={label}>{label}</TableCell>)}</TableRow></TableHead>
        <TableBody aria-hidden="true">{[0, 1, 2].map(row => <TableRow key={row}>
          {columns.map(label => <TableCell key={label}><Skeleton animation={false} /></TableCell>)}
        </TableRow>)}</TableBody>
      </Table>
    </TableContainer>
  </Box>;
}
