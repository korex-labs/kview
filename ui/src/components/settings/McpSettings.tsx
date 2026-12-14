import React, { useEffect, useRef, useState } from "react";
import { Alert, Autocomplete, Box, Checkbox, Dialog, DialogActions, DialogContent, DialogTitle, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, FormControlLabel, MenuItem, TextField, Typography } from "@mui/material";
import { AppButton, DialogActionButton } from "../shared/AppActions";
import DenseSelectField from "../shared/DenseSelectField";
import SettingsIcon from "./SettingsIcon";
import { SettingSection, SettingsMultiSelect } from "./shared";

type Props = { token: string; activeContext: string; activeNamespace: string };
type Rule = { context: string; allNamespaces: boolean; namespaces: string[] };
type Scope = { history?: boolean; resourceMap?: boolean; persistent?: boolean; allContexts: boolean; rules: Rule[] };
type Grant = Scope & { label?: string; id: string; expiresAt: string };
const durations = [[15, "15 minutes"], [60, "1 hour"], [240, "4 hours"], [480, "8 hours"], [720, "12 hours"],
  [1440, "1 day"], [10080, "7 days"], [43200, "30 days"], [129600, "90 days"]] as const;
type Request = Scope & { label?: string; durationMinutes: typeof durations[number][0] };
type Access = { persistenceAvailable: boolean; available: boolean; endpoint: string; availableContexts: string[]; grants: Grant[]; limit: number; createdId?: string };
const row = { display: "flex", gap: 1, alignItems: "center", flexWrap: "wrap" } as const;
const validNamespace = (name: string) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(name);

function validNames(names: unknown): names is string[] {
  return Array.isArray(names) && names.every(name => typeof name === "string" && name.trim() !== "");
}

// Keep response bodies (including errors) out of global connection messages and diagnostics.
async function accessRequest(token: string, signal: AbortSignal, body?: Request | { id: string }) {
  const method = !body ? "GET" : "id" in body ? "DELETE" : "POST";
  const response = await fetch("/api/mcp/access", {
    method, signal, cache: "no-store", redirect: "error",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (response.status === 409 && body) return null;
  if (!response.ok) throw new Error();
  const { persistenceAvailable, available, endpoint, availableContexts, grants, limit, createdId, key } = await response.json() as Access & { key?: string };
  if (typeof persistenceAvailable !== "boolean" || typeof available !== "boolean" || typeof endpoint !== "string" || !validNames(availableContexts) || new Set(availableContexts).size !== availableContexts.length ||
    !Number.isInteger(limit) || limit < 1 || !Array.isArray(grants) || grants.length > limit ||
    grants.some(grant => (!grant || (grant.label !== undefined && typeof grant.label !== "string") || typeof grant.id !== "string" || !grant.id ||
      typeof grant.expiresAt !== "string" || !Number.isFinite(Date.parse(grant.expiresAt)) ||
      typeof grant.allContexts !== "boolean" || [grant.persistent, grant.history, grant.resourceMap].some(flag => flag !== undefined && typeof flag !== "boolean") ||
      !Array.isArray(grant.rules) || !grant.rules.length || grant.rules.some(rule => !rule || !validNames([rule.context]) ||
        !validNames(rule.namespaces) || rule.allNamespaces !== (rule.namespaces.length === 0) || !rule.namespaces.every(validNamespace)) ||
      new Set(grant.rules.map(rule => rule.context)).size !== grant.rules.length))) throw new Error();
  const active = grants.filter(g => Date.parse(g.expiresAt) > Date.now());
  if (method === "POST" && (!active.some(g => g.id === createdId) || typeof key !== "string" || !key)) throw new Error();
  return { persistenceAvailable, available, endpoint, availableContexts, limit, grants: active, createdId, credential: method === "POST" ? key : undefined };
}

export default function McpSettings(props: Props) {
  return <SettingSection title="MCP" icon={<SettingsIcon name="integrations" />}>
    {props.token ? <AccessPanel key={props.token} {...props} /> : <Alert severity="info">Authentication required.</Alert>}
  </SettingSection>;
}

function AccessPanel(props: Props) {
  const { token } = props;
  const [access, setAccess] = useState<Access & { credential?: string }>();
  const [message, setMessage] = useState("");
  const [creating, setCreating] = useState(false);
  const pending = useRef<AbortController | null>(null);

  const request = React.useCallback(async (body?: Request | { id: string }) => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setCreating(false);
    setAccess(undefined);
    setMessage("");
    try {
      let result = await accessRequest(token, controller.signal, body);
      if (controller.signal.aborted) return;
      if (!result) {
        result = await accessRequest(token, controller.signal);
        if (!controller.signal.aborted) setMessage("The grant list changed or is full. Review active grants.");
      }
      if (!controller.signal.aborted && result) setAccess(result);
    } catch {
      if (!controller.signal.aborted) setMessage("Could not confirm MCP access. Refresh before trying again.");
    }
  }, [token]);

  useEffect(() => {
    void request();
    return () => pending.current?.abort();
  }, [request]);

  useEffect(() => {
    if (!access?.grants.length) return;
    const deadline = Math.min(...access.grants.map(g => Date.parse(g.expiresAt)));
    const owner = pending.current;
    let timer: number;
    const expire = () => {
      window.clearTimeout(timer);
      if (pending.current !== owner) return;
      const remaining = deadline - Date.now();
      // Long grants exceed the browser timer range. Re-arm without polling the API.
      if (remaining > 0) timer = window.setTimeout(expire, Math.min(remaining, 86400000));
      else if (access.credential && access.grants.some(g => g.id === access.createdId && Date.parse(g.expiresAt) > Date.now())) {
        setAccess({ ...access, grants: access.grants.filter(g => Date.parse(g.expiresAt) > Date.now()) });
      } else void request();
    };
    expire();
    document.addEventListener("visibilitychange", expire);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", expire);
    };
  }, [access, request]);

  return <>
    {message && <Alert severity="warning">{message}</Alert>}
    {!access && (message ? <AppButton onClick={() => request()}>Refresh</AppButton> : <Typography role="status">Checking access…</Typography>)}
    {access?.endpoint && <Typography variant="body2" sx={{ overflowWrap: "anywhere" }}>Endpoint: <code>{access.endpoint}</code></Typography>}
    {access && !access.available && <Alert severity="info">MCP is unavailable on this server.</Alert>}
    {access?.available && <Box sx={{ ...row, justifyContent: "space-between" }}>
      <Typography variant="subtitle2">Active grants ({access.grants.length}/{access.limit})</Typography>
      <AppButton intent="primary" disabled={access.grants.length >= access.limit} onClick={() => setCreating(true)}>New grant</AppButton>
    </Box>}
    {access?.available && access.grants.length >= access.limit && <Typography variant="body2" color="text.secondary" role="status">Grant limit reached. Wait for a grant to expire or revoke one you no longer need.</Typography>}
    {access?.available && !access.grants.length && <Typography variant="body2" color="text.secondary">No active grants. Create one to connect a trusted local MCP client.</Typography>}
    {access && access.grants.length > 0 && <TableContainer sx={{ maxHeight: 340 }}>
      <Table stickyHeader size="small" aria-label="Active MCP grants" sx={{ "& .MuiTableCell-root": { px: 1, overflowWrap: "anywhere" } }}>
        <TableHead><TableRow>
          <TableCell>Grant</TableCell><TableCell>Scope</TableCell><TableCell>Expires</TableCell><TableCell align="right">Actions</TableCell>
        </TableRow></TableHead>
        <TableBody>{access.grants.slice().reverse().map(grant => <GrantRow key={grant.id} grant={grant} revoke={() => request({ id: grant.id })} />)}</TableBody>
      </Table>
    </TableContainer>}
    {creating && access?.available && <Dialog open fullWidth maxWidth="sm" onClose={() => setCreating(false)}>
      <GrantForm {...props} persistenceAvailable={access.persistenceAvailable} contexts={access.availableContexts} submit={request} cancel={() => setCreating(false)} />
    </Dialog>}
    {access?.credential && <Dialog open fullWidth maxWidth="sm">
      <DialogTitle>MCP grant created</DialogTitle>
      <DialogContent dividers sx={{ display: "grid", gap: 2, overflowWrap: "anywhere" }}>
        <code>{access.endpoint}</code>
        <Credential value={access.credential} expires={Date.parse(access.grants.find(g => g.id === access.createdId)!.expiresAt)} />
      </DialogContent>
      <DialogActions><DialogActionButton action="primary" onClick={() => setAccess({ ...access, credential: undefined, createdId: undefined })}>Done</DialogActionButton></DialogActions>
    </Dialog>}
  </>;
}

function GrantRow({ grant, revoke }: { grant: Grant; revoke: () => void }) {
  const [dialog, setDialog] = useState<"details" | "revoke" | null>(null);
  const close = () => setDialog(null);
  const name = `${grant.label || "Grant"} · ${grant.id.slice(0, 8)}`;
  const first = grant.rules[0];
  const summary = grant.rules.length === 1 && (first.allNamespaces || first.namespaces.length === 1)
    ? `${first.context}: ${first.allNamespaces ? "All namespaces" : first.namespaces[0]}`
    : grant.rules.length === 1 ? `${first.context}: ${first.namespaces.length} namespaces` : `${grant.rules.length} contexts`;
  return <TableRow hover>
    <TableCell component="th" scope="row">
      <Typography variant="body2" noWrap title={name} sx={{ maxWidth: 180 }}>{name}</Typography>
      <Typography variant="caption" color="text.secondary">{grant.persistent ? "Kept after restart" : "Session only"}</Typography>
    </TableCell>
    <TableCell>
      <Typography variant="body2" noWrap title={summary} sx={{ maxWidth: 200 }}>{summary}</Typography>
      <Typography variant="caption" color="text.secondary">Signals{grant.history && " · History"}{grant.resourceMap && " · Resource map"}</Typography>
    </TableCell>
    <TableCell><time dateTime={grant.expiresAt}>{new Date(grant.expiresAt).toLocaleString()}</time></TableCell>
    <TableCell align="right">
      <Box sx={{ ...row, flexWrap: "nowrap", justifyContent: "flex-end" }}>
        <AppButton onClick={() => setDialog("details")}>Details</AppButton>
        <AppButton intent="destructive" onClick={() => setDialog("revoke")}>Revoke</AppButton>
      </Box>
      {dialog && <Dialog open fullWidth maxWidth="xs" onClose={close}>
        <DialogTitle>{dialog === "revoke" ? "Revoke MCP grant?" : "MCP grant details"}</DialogTitle>
        <DialogContent dividers sx={{ overflowWrap: "anywhere" }}>
          <Typography variant="subtitle2" gutterBottom>{name}</Typography>
          {dialog === "revoke" ? <Typography variant="body2">The client will lose access immediately. Reconnecting requires a new token.</Typography> : <>
            {grant.rules.map(rule => <Typography key={rule.context} variant="body2">
              {rule.context}: {rule.allNamespaces ? "All namespaces" : rule.namespaces.join(", ")}
            </Typography>)}
            <Typography variant="body2" sx={{ mt: 1 }}>Cached signals</Typography>
            {grant.history && <Typography variant="body2">Signal history · last 24 hours</Typography>}
            {grant.resourceMap && <Typography variant="body2">Resource map · direct relationships</Typography>}
          </>}
        </DialogContent>
        <DialogActions>
          <DialogActionButton action="cancel" onClick={close}>{dialog === "revoke" ? "Cancel" : "Close"}</DialogActionButton>
          {dialog === "revoke" && <DialogActionButton action="destructive" onClick={revoke}>Revoke grant</DialogActionButton>}
        </DialogActions>
      </Dialog>}
    </TableCell>
  </TableRow>;
}

function Credential({ value, expires }: { value: string; expires: number }) {
  const [visible, setVisible] = useState(false);
  const [feedback, setFeedback] = useState("");
  const copy = async () => {
    if (Date.now() >= expires) return;
    try {
      await navigator.clipboard.writeText(value);
      setFeedback("Credential copied.");
    } catch {
      setFeedback("Copy failed. Reveal and copy manually.");
    }
  };
  return <>
    <Alert severity="info">This bearer credential is available only now. Copy it before clicking Done. Revoke and issue a new grant if lost.</Alert>
    <Box sx={row}>
      <Box component="code" sx={{ overflowWrap: "anywhere" }}>{visible && Date.now() < expires ? value : "••••••••"}</Box>
      <AppButton onClick={() => setVisible(!visible && Date.now() < expires)}>{visible ? "Hide" : "Reveal"}</AppButton>
      <AppButton onClick={copy}>Copy credential</AppButton>
      <Typography variant="caption" role="status">{feedback}</Typography>
    </Box>
  </>;
}

function ScopeMode({ label, all, change, disabled }: { label: string; all: boolean; change: (all: boolean) => void; disabled?: boolean }) {
  return <DenseSelectField label={label} disabled={disabled} sx={{ minWidth: 170 }} value={all ? "all" : "selected"}
    onChange={event => change(event.target.value === "all")}>
    <MenuItem value="selected">Selected</MenuItem>
    <MenuItem value="all">All</MenuItem>
  </DenseSelectField>;
}

type DraftRule = Rule & { input: string };
const scopeRow = { ...row, alignItems: "flex-start" } as const;

function NamespaceChooser({ token, rule, change }: {
  token: string; rule: DraftRule; change: (rule: DraftRule) => void;
}) {
  const { context, input, namespaces } = rule;
  const [open, setOpen] = useState(false);
  const [options, setOptions] = useState<string[]>([]);
  const [hint, setHint] = useState("");
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      setOptions([]);
      setHint("Loading suggestions…");
      try {
        const response = await fetch("/api/mcp/namespaces", {
          method: "GET", signal, cache: "no-store", redirect: "error",
          headers: { Authorization: `Bearer ${token}`, "X-Kview-Context": context },
        });
        if (!response.ok) throw new Error();
        const result = await response.json();
        if (result.context !== context || !validNames(result.namespaces) || !result.namespaces.length ||
          typeof result.truncated !== "boolean" || !result.namespaces.every(validNamespace)) throw new Error();
        if (signal.aborted) return;
        setOptions([...new Set<string>(result.namespaces)]);
        setHint(result.truncated ? "Suggestions are truncated. You can enter names manually." : "");
      } catch {
        if (!signal.aborted) setHint("Suggestions unavailable. Enter names manually.");
      }
    }
    void load();
    return () => controller.abort();
  }, [open, context, token]);

  const canAdd = validNamespace(input) && !namespaces.includes(input);
  const commit = (values: string[]) => {
    if (values.every(validNamespace)) change({ ...rule, namespaces: [...new Set(values)], input: "" });
  };
  const helper = input ? !validNamespace(input) ? "Use 1–63 lowercase letters, digits or internal hyphens."
    : canAdd ? "Press Enter or Add to commit this namespace." : "Already selected. Clear the input."
    : !namespaces.length ? "Add at least one namespace." : "Select a suggestion or type a namespace and press Add.";
  return <>
    <Autocomplete multiple freeSolo size="small" filterSelectedOptions clearOnBlur={false} openOnFocus sx={{ flex: 1, minWidth: 200 }}
      options={options} value={namespaces} inputValue={input} onOpen={() => setOpen(true)} onClose={() => setOpen(false)}
      onInputChange={(_, value, reason) => {
        if (reason === "input" || reason === "clear") change({ ...rule, input: value });
      }}
      onChange={(_, values, reason) => {
        if (reason === "removeOption") change({ ...rule, namespaces: values });
        else commit(values);
      }}
      renderInput={params => <TextField {...params} label={`Namespaces for ${context}`} error={Boolean(input) || !namespaces.length}
        helperText={<>{helper}{open && hint && <span style={{ display: "block" }}>{hint}</span>}</>} />} />
    <AppButton disabled={!canAdd} onClick={() => commit([...namespaces, input])}>Add</AppButton>
  </>;
}

function GrantForm({ token, activeContext, activeNamespace, persistenceAvailable, contexts, submit, cancel }: Props & {
  persistenceAvailable: boolean; contexts: string[]; cancel: () => void; submit: (request: Request) => void;
}) {
  const [picked, setPicked] = useState(() => contexts.includes(activeContext) ? [activeContext] : []);
  const [draft, setDraft] = useState<Omit<Request, "rules">>({ allContexts: false, durationMinutes: 15 });
  const [rows, setRows] = useState<DraftRule[]>(() => contexts.map(context => ({
    context, allNamespaces: false, input: "",
    namespaces: context === activeContext && validNamespace(activeNamespace) ? [activeNamespace] : [],
  })));
  const [accepted, setAccepted] = useState(false);
  const edit = (patch: Partial<typeof draft>) => {
    setAccepted(false);
    setDraft({ ...draft, ...patch });
  };
  const update = (next: DraftRule) => {
    setAccepted(false);
    setRows(rows.map(rule => rule.context === next.context ? next : rule));
  };
  const visible = draft.allContexts ? rows : rows.filter(rule => picked.includes(rule.context));
  const wide = draft.allContexts || visible.length > 1 || visible.some(rule => rule.allNamespaces || rule.namespaces.length > 1);
  const ready = visible.length > 0 && visible.every(rule => !rule.input && (rule.allNamespaces || rule.namespaces.length > 0)) && (!wide || accepted);
  const grant = () => {
    if (!ready) return;
    const rules = visible.map(({ context, allNamespaces, namespaces }) => ({ context, allNamespaces, namespaces: allNamespaces ? [] : namespaces }));
    submit({ ...draft, rules });
  };
  return <>
    <DialogTitle>New MCP grant</DialogTitle>
    <DialogContent dividers sx={{ display: "flex", flexDirection: "column", gap: 2, "& > *": { flexShrink: 0 } }}>
      <Typography variant="body2">A local MCP client can read cached signal metadata. Resource names, rule IDs and timestamps may be sent to its model provider. Only grant access to a trusted client.</Typography>
      <TextField size="small" label="Grant name (optional)" value={draft.label ?? ""} placeholder="Local assistant" slotProps={{ htmlInput: { maxLength: 64 } }} onChange={event => edit({ label: event.target.value })} />
    <Box sx={scopeRow} role="group" aria-label="Context selection">
      <ScopeMode label="Context scope" all={draft.allContexts} change={allContexts => edit({ allContexts })} />
      {!draft.allContexts && <Box sx={{ flex: 1, minWidth: 200 }}>
        <SettingsMultiSelect id="mcp-contexts" label="Contexts" options={contexts.map(value => ({ value, label: value }))}
          value={picked} onChange={values => { setAccepted(false); setPicked(values); }} error={!picked.length ? "Select at least one context." : undefined} />
      </Box>}
    </Box>
    {visible.length > 1 && <Box><AppButton disabled={visible.some(rule => !!rule.input) || visible.every(rule => rule.allNamespaces)} onClick={() => {
      setAccepted(false);
      setRows(rows.map(rule => visible.includes(rule) ? { ...rule, allNamespaces: true } : rule));
    }}>Use all namespaces for listed contexts</AppButton></Box>}
    {visible.map(rule => <Box key={rule.context} role="group" aria-label={`Rule for ${rule.context}`}>
      <Typography variant="subtitle2" sx={{ mb: 1, overflowWrap: "anywhere" }}>{rule.context}</Typography>
      <Box sx={scopeRow}>
        <ScopeMode label="Namespace scope" disabled={!!rule.input} all={rule.allNamespaces} change={allNamespaces => update({ ...rule, allNamespaces })} />
        {!rule.allNamespaces && <NamespaceChooser token={token} rule={rule} change={update} />}
      </Box>
    </Box>)}
    <Box><DenseSelectField label="Expiry" value={draft.durationMinutes} onChange={event => {
      const selected = durations.find(([minutes]) => minutes === Number(event.target.value));
      if (selected) edit({ durationMinutes: selected[0] });
    }}>
      {durations.map(([minutes, label]) => <MenuItem key={minutes} value={minutes}>{label}</MenuItem>)}
    </DenseSelectField></Box>
    {persistenceAvailable && <FormControlLabel label="Keep after restart" control={<Checkbox size="small" checked={!!draft.persistent}
      onChange={event => edit({ persistent: event.target.checked })} />} />}
    <Typography variant="caption">{draft.persistent ? "Access continues until expiry or revocation." : "This grant ends when kview stops, even if the expiry date is later."}</Typography>
    <Box>
      <Typography variant="subtitle2">Optional read access</Typography>
      <FormControlLabel label="Signal history · hourly namespace counts for the last 24 hours (requires History)" control={<Checkbox size="small" checked={!!draft.history} onChange={event => edit({ history: event.target.checked })} />} />
      <FormControlLabel label="Resource map · names of directly related workloads and Services" control={<Checkbox size="small" checked={!!draft.resourceMap} onChange={event => edit({ resourceMap: event.target.checked })} />} />
    </Box>
    {wide && <Alert severity="warning">
      Wide access shares signal metadata for the context and namespace rules shown above. Only listed contexts are included.
      <Box><FormControlLabel label="I authorize this wide access" control={<Checkbox size="small" checked={accepted} onChange={event => setAccepted(event.target.checked)} />} /></Box>
    </Alert>}
    </DialogContent>
    <DialogActions>
      <DialogActionButton action="cancel" onClick={cancel}>Cancel</DialogActionButton>
      <DialogActionButton action="primary" disabled={!ready} onClick={grant}>Grant access</DialogActionButton>
    </DialogActions>
  </>;
}
