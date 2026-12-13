import { useEffect, useState } from "react";
import InfoOutlinedIcon from "@mui/icons-material/InfoOutlined";
import { Alert, Dialog, DialogActions, DialogContent, DialogTitle, Typography } from "@mui/material";
import { getClusterDetails, type ClusterDetails } from "../clusterDetailsApi";
import { AppIconButton, DialogActionButton } from "./shared/AppActions";
import KeyValueTable from "./shared/KeyValueTable";

type Selection = { context: string; token: string };

function downloadTemplate({ context, cluster, namespace, endpoint }: ClusterDetails) {
  const template = {
    apiVersion: "v1",
    kind: "Config",
    clusters: [{ name: cluster, cluster: { server: endpoint } }],
    contexts: [{ name: context, context: { cluster, namespace } }],
    "current-context": context,
    users: [],
  };
  const blob = new Blob([JSON.stringify(template, null, 2)], { type: "application/json" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = "kubeconfig-incomplete-template.json";
  try {
    link.click();
  } finally {
    URL.revokeObjectURL(link.href);
  }
}

function ClusterDetailsDialog({ context, token, onClose }: Selection & { onClose: () => void }) {
  const [details, setDetails] = useState<ClusterDetails | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    getClusterDetails(token, context, signal).then(
      result => { if (!signal.aborted) setDetails(result); },
      () => { if (!signal.aborted) setFailed(true); },
    );
    return () => controller.abort();
  }, [context, token]);

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle>Cluster details</DialogTitle>
      <DialogContent dividers sx={{ display: "grid", gap: 1.5, overflowWrap: "anywhere" }}>
        {failed ? (
          <Alert severity="error">Could not load cluster details for {context}.</Alert>
        ) : details ? (
          <>
            <Typography variant="subtitle2">Configured connection</Typography>
            <KeyValueTable columns={2} rows={[
              { label: "Context", value: details.context },
              { label: "Cluster", value: details.cluster },
              { label: "User", value: details.user },
              { label: "Namespace", value: details.namespace },
              { label: "Endpoint (origin only)", value: details.endpoint },
              { label: "Authentication type", value: details.authType },
            ]} />
            <Typography variant="subtitle2">API check</Typography>
            <KeyValueTable columns={2} rows={[
              { label: "Status", value: details.status },
              { label: "Server version", value: details.version },
              { label: "Checked at", value: details.checkedAt },
            ]} />
            <Typography variant="body2" color="text.secondary">
              The kubeconfig template is incomplete. It contains no credentials or CA certificates.
              Verify the server address and configure trust and authentication before use.
            </Typography>
          </>
        ) : <Typography role="status">Checking {context}…</Typography>}
      </DialogContent>
      <DialogActions>
        {details && (
          <DialogActionButton action="secondary" onClick={() => downloadTemplate(details)}>
            Download incomplete template
          </DialogActionButton>
        )}
        <DialogActionButton action="cancel" onClick={onClose}>Close</DialogActionButton>
      </DialogActions>
    </Dialog>
  );
}

export default function ClusterDetailsButton({ context, token }: Selection) {
  const [selection, setSelection] = useState<Selection | null>(null);
  // Invalidate before rendering, not in an effect after the old download has painted.
  const current = selection && selection.context === context && selection.token === token;
  if (selection && !current) setSelection(null);
  return (
    <>
      <AppIconButton tooltip="Cluster details" label="Cluster details" color="inherit" aria-haspopup="dialog"
        onClick={() => setSelection({ context, token })}>
        <InfoOutlinedIcon fontSize="small" />
      </AppIconButton>
      {current && <ClusterDetailsDialog context={context} token={token} onClose={() => setSelection(null)} />}
    </>
  );
}
