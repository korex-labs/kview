import { Box, Table, TableBody, TableCell, TableHead, TableRow, Typography } from "@mui/material";
import StatusChip from "../../shared/StatusChip";
import EmptyState from "../../shared/EmptyState";
import ResourceLinkChip from "../../shared/ResourceLinkChip";

type EndpointRow = {
  addresses: string[];
  ports?: { name?: string; port?: number; protocol?: string }[];
  ready?: boolean;
  serving?: boolean;
  terminating?: boolean;
  nodeName?: string;
  targetRef?: { kind: string; name: string; namespace?: string; uid?: string };
};

export type ServiceEndpoints = {
  coverage?: "complete" | "partial" | "unknown";
  truncated?: boolean;
  rows?: EndpointRow[];
  ready: number;
  notReady: number;
};

function EndpointConditions({ ready, serving, terminating }: Pick<EndpointRow, "ready" | "serving" | "terminating">) {
  return <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.5 }}>
    <StatusChip label={ready == null ? "Readiness unknown" : ready ? "Ready" : "Not ready"}
      color={ready == null ? "default" : ready ? "success" : "warning"} />
    <StatusChip label={serving == null ? "Serving unknown" : serving ? "Serving" : "Not serving"}
      color={serving == null ? "default" : serving ? "success" : "warning"} />
    <StatusChip label={terminating == null ? "Termination unknown" : terminating ? "Terminating" : "Not terminating"}
      color={terminating ? "warning" : "default"} />
  </Box>;
}

export default function ServiceEndpointTable({ endpoints, namespace, onOpenNode, onOpenPod }: {
  endpoints?: ServiceEndpoints;
  namespace: string;
  onOpenNode: (name: string) => void;
  onOpenPod: (name: string, namespace: string) => void;
}) {
  const rows = endpoints?.rows || [];
  const partial = endpoints?.truncated || endpoints?.coverage === "partial";
  return <>
    {partial ? <Typography variant="body2">Partial endpoint list{endpoints?.truncated ? " (truncated)" : ""}.</Typography>
      : endpoints?.coverage !== "complete" ? <Typography variant="body2">EndpointSlice coverage is unknown.</Typography>
      : !rows.length && <EmptyState message="No endpoints found for this Service." />}
    {rows.length > 0 && <Box sx={{ overflowX: "auto" }}>
      <Table size="small" aria-label="Service endpoints">
        <TableHead><TableRow>
          <TableCell>Addresses</TableCell><TableCell>Ports</TableCell><TableCell>Conditions</TableCell>
          <TableCell>Node</TableCell><TableCell>Target</TableCell>
        </TableRow></TableHead>
        <TableBody>{rows.map((row, index) => {
          const node = row.nodeName?.trim();
          const target = row.targetRef;
          const targetNamespace = target?.namespace || (target?.kind === "Pod" ? namespace : "");
          const label = target && [target.kind, targetNamespace, target.name].filter(Boolean).join("/");
          return <TableRow key={index}>
            <TableCell>{row.addresses?.join(", ") || "—"}</TableCell>
            <TableCell>{row.ports?.map(p => `${p.name ? `${p.name}: ` : ""}${p.port ?? "—"}${p.protocol ? `/${p.protocol}` : ""}`).join(", ") || "—"}</TableCell>
            <TableCell><EndpointConditions {...row} /></TableCell>
            <TableCell>{node ? <ResourceLinkChip label={node} onClick={() => onOpenNode(node)} /> : "—"}</TableCell>
            <TableCell>{target?.kind === "Pod" && target.name && label
              ? <ResourceLinkChip label={label} onClick={() => onOpenPod(target.name, targetNamespace)} />
              : label || "—"}</TableCell>
          </TableRow>;
        })}</TableBody>
      </Table>
    </Box>}
  </>;
}
