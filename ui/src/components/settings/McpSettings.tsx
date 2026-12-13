import React, { useEffect, useRef, useState } from "react";
import { Alert, Autocomplete, Box, Checkbox, FormControlLabel, MenuItem, TextField, Typography } from "@mui/material";
import { AppButton } from "../shared/AppActions";
import DenseSelectField from "../shared/DenseSelectField";
import SettingsIcon from "./SettingsIcon";
import { SettingSection, SettingsMultiSelect } from "./shared";

type Props = { token: string; activeContext: string; activeNamespace: string; namespaces: string[] };
type Scope = { allContexts: boolean; contexts: string[]; allNamespaces: boolean; namespaces: string[] };
type Grant = Scope & { id: string; expiresAt: string };
type Request = Scope & { durationMinutes: 15 | 60 | 240 };
type Access = { available: boolean; endpoint: string; availableContexts: string[]; grant: Grant | null };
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
  const { available, endpoint, availableContexts, grant, key } = await response.json() as Access & { key?: string };
  if (typeof available !== "boolean" || typeof endpoint !== "string" || !validNames(availableContexts) ||
    (grant !== null && (!grant || typeof grant.id !== "string" || !grant.id ||
      typeof grant.expiresAt !== "string" || !Number.isFinite(Date.parse(grant.expiresAt)) ||
      !validNames(grant.contexts) || grant.allContexts !== (grant.contexts.length === 0) ||
      !validNames(grant.namespaces) || grant.allNamespaces !== (grant.namespaces.length === 0) ||
      !grant.namespaces.every(validNamespace)))) throw new Error();
  if (method === "POST" && (!grant || typeof key !== "string" || !key)) throw new Error();
  const active = grant && Date.parse(grant.expiresAt) > Date.now() ? grant : null;
  return { available, endpoint, availableContexts, grant: active, credential: method === "POST" && active ? key : undefined };
}

export default function McpSettings(props: Props) {
  return <SettingSection title="MCP" icon={<SettingsIcon name="integrations" />}>
    <Typography variant="body2">A local MCP client can read cached signal metadata. Resource names, rule IDs and timestamps may be sent to its model provider. Only grant access to a trusted client.</Typography>
    {props.token ? <AccessPanel key={props.token} {...props} /> : <Alert severity="info">Authentication required.</Alert>}
  </SettingSection>;
}

function AccessPanel(props: Props) {
  const { token } = props;
  const [access, setAccess] = useState<Access & { credential?: string }>();
  const [message, setMessage] = useState("");
  const pending = useRef<AbortController | null>(null);

  const request = React.useCallback(async (body?: Request | { id: string }) => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setAccess(undefined);
    setMessage("");
    try {
      let result = await accessRequest(token, controller.signal, body);
      if (controller.signal.aborted) return;
      if (!result) {
        result = await accessRequest(token, controller.signal);
        if (!controller.signal.aborted) setMessage("Access changed elsewhere. Review the current scope.");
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

  const grant = access?.grant;
  useEffect(() => {
    if (!grant) return;
    const remaining = () => Date.parse(grant.expiresAt) - Date.now();
    const owner = pending.current;
    const expire = () => { if (pending.current === owner && remaining() <= 0) void request(); };
    const timer = window.setTimeout(expire, Math.max(0, remaining()));
    document.addEventListener("visibilitychange", expire);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", expire);
    };
  }, [grant, request]);

  return <>
    {message && <Alert severity="warning">{message}</Alert>}
    {!access && (message ? <AppButton onClick={() => request()}>Refresh</AppButton> : <Typography role="status">Checking access…</Typography>)}
    {access?.endpoint && <Typography variant="body2" sx={{ overflowWrap: "anywhere" }}>Endpoint: <code>{access.endpoint}</code></Typography>}
    {access && !access.available && <Alert severity="info">MCP is unavailable on this server.</Alert>}
    {grant ? <>
      <Typography variant="subtitle2">Active scope</Typography>
      <Typography variant="body2">Contexts: {grant.allContexts ? "All" : grant.contexts.join(", ")}</Typography>
      <Typography variant="body2">Namespaces: {grant.allNamespaces ? "All" : grant.namespaces.join(", ")}</Typography>
      <Typography variant="body2">Expires <time dateTime={grant.expiresAt}>{new Date(grant.expiresAt).toLocaleString()}</time></Typography>
      {access?.credential && <Credential value={access.credential} expires={Date.parse(grant.expiresAt)} />}
      <Box><AppButton intent="destructive" onClick={() => request({ id: grant.id })}>Revoke</AppButton></Box>
    </> : access?.available && <GrantForm {...props} contexts={access.availableContexts} submit={request} />}
  </>;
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
    <Alert severity="info">This bearer credential is available only now. Once you leave, revoke and grant again to get a new one.</Alert>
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

function GrantForm({ activeContext, activeNamespace, namespaces, contexts, submit }: Omit<Props, "token"> & {
  contexts: string[]; submit: (request: Request) => void;
}) {
  const [draft, setDraft] = useState<Request>({
    allContexts: false, contexts: contexts.includes(activeContext) ? [activeContext] : [],
    allNamespaces: false, namespaces: validNamespace(activeNamespace) ? [activeNamespace] : [], durationMinutes: 15,
  });
  const [input, setInput] = useState("");
  const [accepted, setAccepted] = useState(false);
  const edit = (patch: Partial<Request>) => {
    setAccepted(false);
    setDraft({ ...draft, ...patch });
  };
  const wide = draft.allContexts || draft.allNamespaces || draft.contexts.length > 1 || draft.namespaces.length > 1;
  const missingContexts = !draft.allContexts && !draft.contexts.length;
  const missingNamespaces = !draft.allNamespaces && !draft.namespaces.length;
  const canAdd = validNamespace(input) && !draft.namespaces.includes(input);
  const ready = !missingContexts && !missingNamespaces && !input && (!wide || accepted);
  const add = (next: string[]) => {
    if (!next.every(validNamespace)) return;
    edit({ namespaces: Array.from(new Set(next)) });
    setInput("");
  };
  const grant = () => {
    if (!ready) return;
    submit({ ...draft, contexts: draft.allContexts ? [] : draft.contexts, namespaces: draft.allNamespaces ? [] : draft.namespaces });
  };
  return <>
    <Box sx={row}>
      <ScopeMode label="Context scope" all={draft.allContexts} change={allContexts => edit({ allContexts })} />
      {!draft.allContexts && <Box sx={{ flex: 1, minWidth: 200 }}>
        <SettingsMultiSelect id="mcp-contexts" label="Contexts" options={contexts.map(value => ({ value, label: value }))}
          value={draft.contexts} onChange={values => edit({ contexts: values })} error={missingContexts ? "Select at least one context." : undefined} />
      </Box>}
    </Box>
    <Box sx={row}>
      <ScopeMode label="Namespace scope" disabled={Boolean(input)} all={draft.allNamespaces} change={allNamespaces => edit({ allNamespaces })} />
      {!draft.allNamespaces && <>
        <Autocomplete multiple freeSolo size="small" filterSelectedOptions clearOnBlur={false} sx={{ flex: 1, minWidth: 200 }}
          options={namespaces.filter(validNamespace)} value={draft.namespaces} inputValue={input}
          onInputChange={(_, value, reason) => { if (reason === "input" || reason === "clear") setInput(value); }}
          onChange={(_, values, reason) => {
            if (reason === "removeOption") edit({ namespaces: values });
            else add(values);
          }}
          renderInput={params => <TextField {...params} label="Namespaces" error={Boolean(input) || missingNamespaces}
            helperText={input ? !validNamespace(input) ? "Use 1–63 lowercase letters, digits or internal hyphens."
              : canAdd ? "Press Enter or Add to commit this namespace." : "Already selected. Clear the input."
              : missingNamespaces ? "Add at least one namespace." : "Select a suggestion or type a namespace and press Add."} />} />
        <AppButton disabled={!canAdd} onClick={() => add([...draft.namespaces, input])}>Add</AppButton>
      </>}
    </Box>
    <Box><DenseSelectField label="Expiry" value={draft.durationMinutes} onChange={event => {
      const durationMinutes = Number(event.target.value);
      if (durationMinutes === 15 || durationMinutes === 60 || durationMinutes === 240) edit({ durationMinutes });
    }}>
      <MenuItem value={15}>15 minutes</MenuItem>
      <MenuItem value={60}>1 hour</MenuItem>
      <MenuItem value={240}>4 hours</MenuItem>
    </DenseSelectField></Box>
    {wide && <Alert severity="warning">
      Wide access shares signal metadata for every combination of {draft.allContexts ? "all contexts" : draft.contexts.join(", ")} and {draft.allNamespaces ? "all namespaces" : draft.namespaces.join(", ")}.
      <Box><FormControlLabel label="I authorize this wide access" control={<Checkbox size="small" checked={accepted} onChange={event => setAccepted(event.target.checked)} />} /></Box>
    </Alert>}
    <Box><AppButton intent="primary" disabled={!ready} onClick={grant}>Grant access</AppButton></Box>
  </>;
}
