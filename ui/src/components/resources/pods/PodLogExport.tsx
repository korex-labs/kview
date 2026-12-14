import React, { useEffect, useRef, useState } from "react";
import { Alert, Box, Checkbox, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, FormGroup, MenuItem, Stack, TextField, Typography } from "@mui/material";
import DownloadIcon from "@mui/icons-material/Download";
import DenseSelectField from "../../shared/DenseSelectField";
import { AppIconButton, DialogActionButton } from "../../shared/AppActions";

type Source = { name: string; kind: string };
type Props = {
  token: string; context: string; namespace: string; pod: string; uid: string;
  sources: Source[]; containers: string[]; previous: boolean; lines: number; disabled: boolean;
};
const presets = { "15m": 15, "1h": 60, "6h": 360, "24h": 1440 };
type Range = "lines" | "all" | "custom" | keyof typeof presets;
// The server allows 32 MiB of payload; leave room for ZIP metadata.
const maxBytes = 33 * 1024 * 1024;
const maxContainers = 32;

async function attachment(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Download response has no body.");
  const parts: ArrayBuffer[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new Error("Download exceeds the browser size limit. Select fewer containers or a smaller range.");
      }
      parts.push(value.slice().buffer);
    }
  } finally { reader.releaseLock(); }
  return new Blob(parts, { type: response.headers.get("Content-Type") || "application/octet-stream" });
}

function ExportDialog({ onClose, ...p }: Props & { onClose: () => void }) {
  const [selected, setSelected] = useState(() => p.sources.filter(s => p.containers.includes(s.name) || p.sources.length === 1).map(s => s.name));
  const [instance, setInstance] = useState(p.previous ? "previous" : "current");
  const [range, setRange] = useState<Range>("lines");
  const [lines, setLines] = useState(String(p.lines));
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [partial, setPartial] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const validLines = /^\d+$/.test(lines) && Number(lines) >= 1 && Number(lines) <= 100000;
  const start = new Date(from), end = new Date(to);
  const validTime = start < end;
  const invalidOrder = !!from && !!to && !validTime;
  const valid = selected.length > 0 && selected.length <= maxContainers && (range !== "lines" || validLines) && (range !== "custom" || validTime);
  async function download() {
    if (!valid || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true); setError(""); setPartial(false);
    try {
      const query = new URLSearchParams({ uid: p.uid, instance, range: range === "all" || range === "lines" ? range : "time" });
      selected.forEach(name => query.append("container", name));
      if (range === "lines") query.set("lines", String(Number(lines)));
      else if (range !== "all") {
        const until = range === "custom" ? end : new Date();
        const since = range === "custom" ? start : new Date(until.getTime() - presets[range] * 60000);
        query.set("from", since.toISOString()); query.set("to", until.toISOString());
      }
      const path = `/api/namespaces/${encodeURIComponent(p.namespace)}/pods/${encodeURIComponent(p.pod)}/logs/download?${query}`;
      const response = await fetch(path, { headers: { Authorization: `Bearer ${p.token}`, "X-Kview-Context": p.context }, signal: controller.signal });
      if (controller.signal.aborted) return;
      if (!response.ok) {
        const advice: Record<number, string> = {
          403: "Check permission to read the Pod and its logs.", 409: "Pod identity changed. Reopen the drawer.",
          413: "Select fewer containers or a smaller log range.", 504: "The request timed out. Try a smaller range.",
        };
        throw new Error(`Log download failed (HTTP ${response.status}). ${advice[response.status] || "Check that the requested logs are available and try again."}`);
      }
      const blob = await attachment(response);
      if (controller.signal.aborted) return;
      const disposition = response.headers.get("Content-Disposition") || "";
      const filename = /filename="([^"]+)"/i.exec(disposition)?.[1] || /filename=([^;\s]+)/i.exec(disposition)?.[1];
      const anchor = document.createElement("a");
      anchor.download = filename?.split(/[\\/]/).pop() || `${p.pod}-logs.${blob.type.includes("zip") ? "zip" : "txt"}`;
      anchor.href = URL.createObjectURL(blob);
      document.body.appendChild(anchor);
      try { anchor.click(); } finally {
        anchor.remove(); window.setTimeout(() => URL.revokeObjectURL(anchor.href), 0);
      }
      if (response.headers.get("X-Kview-Export-Partial") === "true") setPartial(true);
      else onClose();
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "Log download failed.");
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return <Dialog open onClose={onClose} fullWidth maxWidth="xs" aria-labelledby="export-logs-title">
    <DialogTitle id="export-logs-title">Download logs</DialogTitle>
    <DialogContent><Stack spacing={2} sx={{ pt: 1 }}>
      <Box><Typography variant="subtitle2">Containers</Typography>
        {p.sources.length === 1 ? <Typography>{p.sources[0].name} ({p.sources[0].kind})</Typography> : <FormGroup>
          <FormControlLabel label="Select all" control={<Checkbox size="small" disabled={busy} checked={selected.length === p.sources.length} indeterminate={selected.length > 0 && selected.length < p.sources.length} onChange={(_, checked) => setSelected(checked ? p.sources.map(s => s.name) : [])} />} />
          {p.sources.map(s => <FormControlLabel key={s.name} label={`${s.name} (${s.kind})`} control={<Checkbox size="small" disabled={busy} checked={selected.includes(s.name)} onChange={(_, checked) => setSelected(names => checked ? [...names, s.name] : names.filter(n => n !== s.name))} />} />)}
        </FormGroup>}
        {selected.length > maxContainers && <Alert severity="warning">Select at most {maxContainers} containers per download.</Alert>}
      </Box>
      <DenseSelectField label="Instance" value={instance} disabled={busy} onChange={e => setInstance(e.target.value)}>
        <MenuItem value="current">Current</MenuItem><MenuItem value="previous">Previous</MenuItem><MenuItem value="both">Both</MenuItem>
      </DenseSelectField>
      <DenseSelectField label="Range" value={range} disabled={busy} onChange={e => setRange(e.target.value as Range)}>
        <MenuItem value="lines">Last N lines per instance</MenuItem><MenuItem value="all">All available</MenuItem>
        {Object.keys(presets).map(key => <MenuItem key={key} value={key}>Last {key}</MenuItem>)}<MenuItem value="custom">Custom interval</MenuItem>
      </DenseSelectField>
      {range === "lines" && <TextField size="small" label="Lines per instance" type="number" value={lines} disabled={busy} error={!validLines} helperText="1–100,000" onChange={e => setLines(e.target.value)} />}
      {range === "custom" && <>
        <Typography variant="caption">Local time ({Intl.DateTimeFormat().resolvedOptions().timeZone}). From must be before To.</Typography>
        <TextField size="small" label="From" type="datetime-local" slotProps={{ inputLabel: { shrink: true } }} value={from} disabled={busy} onChange={e => setFrom(e.target.value)} />
        <TextField size="small" label="To" type="datetime-local" slotProps={{ inputLabel: { shrink: true } }} value={to} disabled={busy}
          error={invalidOrder} helperText={invalidOrder ? "Choose an end time after From." : undefined}
          onChange={e => setTo(e.target.value)} />
      </>}
      {error && <Alert severity="error">{error}</Alert>}
      {partial && <Alert severity="warning">Partial archive downloaded. Some requested logs are incomplete or unavailable; see the archive for details.</Alert>}
    </Stack></DialogContent>
    <DialogActions><DialogActionButton action="cancel" onClick={onClose}>{partial ? "Close" : "Cancel"}</DialogActionButton>
      <DialogActionButton action="primary" disabled={!valid || busy} onClick={() => void download()}>{busy ? "Downloading…" : "Download"}</DialogActionButton></DialogActions>
  </Dialog>;
}

export default function PodLogExport(props: Props) {
  const [open, setOpen] = useState(false);
  return <><AppIconButton label="Download logs…" tooltip="Download logs…" disabled={props.disabled || !props.sources.length} onClick={() => setOpen(true)}><DownloadIcon fontSize="small" /></AppIconButton>
    {open && !props.disabled && <ExportDialog {...props} onClose={() => setOpen(false)} />}</>;
}
