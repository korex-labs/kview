import { AppButton } from "../../shared/AppActions";
import { createPortal } from "react-dom";
import { DashboardLoadingStatus, DashboardToolbar } from "./DashboardToolbar";
import DenseSelectField from "../../shared/DenseSelectField";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Autocomplete, Box, Checkbox, Chip, MenuItem, TextField, Typography } from "@mui/material";
import { emptyHistoryCatalog, historyOptions, mergeHistoryCatalog, mergeHistoryOptions, parseHistoryCatalog, signalTypeLabel, type HistoryCatalog } from "./historyOptions";
import type { ApiDataplaneSignalCatalogResponse } from "../../../types/api";
import { apiGetWithContext } from "../../../api";
import { useOptionalUserSettings } from "../../../settingsContext";
import { closestHistoryHours, historyPeriod, historyPeriods, effectiveHistoryNamespaceRanking, historyNamespaceRankings, normalizeHistoryContextPreferences, normalizeHistoryPreferences, type HistoryChartType, type SeverityChartType, type HistoryNamespaceRanking, type HistoryContextPreferences, type HistoryPreferences } from "../../../historyPreferences";
import { useHistoryRetention } from "./useHistoryRetention";
import InfoHint from "../../shared/InfoHint";
import { historyError, historyStorage } from "./historyPresentation";
import { useDashboardCaptureCopy } from "./dashboardCaptureCopy";
import HistoryChartCard from "./HistoryChartCard";
import SignalTrendsChart from "./SignalTrendsChart";
import { taggedNodeKeys, namespaceSelection, parseSignalTrends, sampleLabel, trendLines, trendURL, trendWindow, trendDetail, type NamespaceInventory, type SignalTrends, type TrendMode, type TrendQuery, type TrendSeries } from "./signalTrends";

import type { HistoryNavigate } from "./historyDrilldown";

export type SignalHistoryProps = { active: boolean; onNavigate?: HistoryNavigate; token: string; context: string; favouriteNamespaces?: string[]; recentNamespaces?: string[]; namespaceInventory?: NamespaceInventory };
type Option = { key: string; label: string };
type Group = "rules" | "nodes" | "namespaces";
const modeLabels: Record<HistoryNamespaceRanking, string> = { top10: "Top 10", custom: "Custom", favourites: "Favourites", recent: "Recent", tag: "Tag" };
const titles = { severity: "Severity", rules: "Signal types", nodes: "Nodes", namespaces: "Namespaces" };
const typeLabels = { histogram: "Histogram", stackedHistogram: "Stacked Histogram", lineHistogram: "Line Histogram", stackedDelta: "Stacked Delta" };
const requestMode = (mode: HistoryNamespaceRanking, type: HistoryChartType): TrendMode => mode === "top10" ? (type === "stackedDelta" ? "topChanges10" : "topSignals10") : mode;
export default function SignalHistoryPanel(props: SignalHistoryProps) {
  const policy = useHistoryRetention(props.token, props.context, props.active);
  return <SignalHistoryScope key={policy.policyRevision} {...props} {...policy} />;
}
function SignalHistoryScope({ active, retention, reload, onNavigate, token, context, favouriteNamespaces = [], recentNamespaces = [], namespaceInventory }: SignalHistoryProps & ReturnType<typeof useHistoryRetention>) {
  const provider = useOptionalUserSettings();
  const settings = provider?.settings;
  const tags = settings?.resourceTags;
  const [localPreferences, setLocalPreferences] = useState(normalizeHistoryPreferences);
  const preferences = settings?.history ?? localPreferences;
  const warm = useRef<TrendSnapshot | null>(null);
  const [toolbar, setToolbar] = useState<HTMLElement | null>(null);
  const canRead = active && typeof retention === "number";
  const cap = retention === 90 ? 90 : 30;
  const days = Math.min(preferences.days, cap);
  const capped = days !== preferences.days;
  const [cappedHours, setCappedHours] = useState<number>();
  const hours = capped && cappedHours !== undefined ? cappedHours : closestHistoryHours(days, preferences.hours);
  const scoped = normalizeHistoryContextPreferences(Object.prototype.hasOwnProperty.call(preferences.contexts, context) ? preferences.contexts[context] : undefined);
  // Only explicit control edits write preferences. Reads, polling, search and
  // inventory discovery never write back or replace a retained identity.
  const edit = (update: (old: HistoryPreferences) => HistoryPreferences) => {
    if (provider) provider.setSettings(old => ({ ...old, history: update(old.history) }));
    else setLocalPreferences(update);
  };
  const editContext = (patch: Partial<HistoryContextPreferences>) => edit(old => ({ ...old, contexts: { ...old.contexts, [context]: { ...normalizeHistoryContextPreferences(Object.prototype.hasOwnProperty.call(old.contexts, context) ? old.contexts[context] : undefined), ...patch } } }));
  const [choicesRetry, setChoicesRetry] = useState(0);
  const [windowAnchor] = useState(Date.now);
  const { resolutionMinutes, samplesPerBucket } = trendDetail(days, hours);
  const window = useMemo(() => trendWindow(days, windowAnchor, resolutionMinutes), [days, windowAnchor, resolutionMinutes]);
  const [inventory, setInventory] = useState<HistoryCatalog>(emptyHistoryCatalog);
  const [inventoryError, setInventoryError] = useState("");
  const [ruleLabels, setRuleLabels] = useState<ReadonlyMap<string, string>>(() => new Map());
  useEffect(() => {
    if (!canRead) return;
    let current = true;
    const controller = new AbortController();
    void apiGetWithContext<ApiDataplaneSignalCatalogResponse>("/api/dataplane/signals/catalog", token, context, { signal: controller.signal }).then(result => {
      if (!current || (result.active && result.active !== context)) return;
      setRuleLabels(new Map((result.items || []).filter(item => typeof item.type === "string" && typeof item.label === "string" && item.label.trim()).map(item => [item.type, item.label])));
    }).catch(() => { /* Optional names: retain readable fallback and history evidence. */ });
    return () => { current = false; controller.abort(); };
  }, [context, token, choicesRetry, canRead]);
  const [catalogTruncated, setCatalogTruncated] = useState(false);
  useEffect(() => {
    if (!canRead) return;
    let current = true;
    const controller = new AbortController();
    void apiGetWithContext<unknown>("/api/history/inventory", token, context, { signal: controller.signal }).then(raw => {
      if (!current) return;
      if (!raw || typeof raw !== "object" || (raw as { context?: unknown }).context !== context) throw new Error("Mismatched history inventory.");
      setInventory(parseHistoryCatalog(raw)); setInventoryError("");
    }).catch(cause => { if (current) setInventoryError(historyError(cause)); });
    return () => { current = false; controller.abort(); };
  }, [context, token, choicesRetry, canRead]);
  const { rulesMode, namespaceMode, rules, nodes, namespaces, namespaceTags, nodeTags } = scoped;
  const [search, setSearch] = useState<Record<string, string>>({});
  useEffect(() => { if (!active) setSearch({}); }, [active]);
  const [options, setOptions] = useState<HistoryCatalog>(emptyHistoryCatalog);
  const evidence = useCallback((data: SignalTrends) => setOptions(old => {
    const catalog = data.catalog || emptyHistoryCatalog();
    return mergeHistoryCatalog(old, catalog, { rules: mergeHistoryOptions(data.rules, data.diagnostics.supportedRules.map(key => ({ key, label: key.replace(/_/g, " ") }))), nodes: data.nodes, namespaces: data.namespaces, truncated: false });
  }), []);
  if (!active) return null;
  const namespaceFeatures = {
    favourites: settings?.appearance.dashboardFavouriteNamespaceFilters ?? false,
    recent: settings?.appearance.dashboardRecentNamespaceFilters ?? false,
    tags: tags?.enabled ?? false,
    tagIds: tags?.enabled ? tags.definitions.map(tag => tag.id) : [],
  };
  const namespacesMode = effectiveHistoryNamespaceRanking(namespaceMode, namespaceTags, namespaceFeatures);
  const selectedNamespaces = namespaceSelection(requestMode(namespacesMode, scoped.namespacesType), { context, token, favourites: favouriteNamespaces, recent: recentNamespaces, custom: namespaces, tagIds: namespaceTags, tags, inventory: namespaceInventory });
  const nodesMode = effectiveHistoryNamespaceRanking(scoped.nodesMode, nodeTags, namespaceFeatures);
  const selectedNodes = nodesMode === "tag" ? taggedNodeKeys(context, inventory.nodes, nodeTags, tags) : nodesMode === "custom" ? nodes : [];
  const query: TrendQuery = { context, ...window, resolutionMinutes, rulesMode: requestMode(rulesMode, scoped.rulesType), nodesMode: nodesMode === "tag" ? "custom" : requestMode(nodesMode, scoped.nodesType), namespacesMode: requestMode(namespacesMode, scoped.namespacesType), rules: rulesMode === "custom" ? rules : [], nodes: selectedNodes, namespaces: selectedNamespaces };
  const validInventory = namespaceInventory?.context === context && namespaceInventory.token === token;
  const namespaceOptions = mergeHistoryOptions(options.namespaces, inventory.namespaces, validInventory ? namespaceInventory.items.map(item => ({ key: item.name, label: item.name })) : []);
  const nodeOptions = mergeHistoryOptions(options.nodes.map(option => ({ ...option, label: `${option.label} · retained` })), inventory.nodes.map(option => ({ ...option, label: `${option.label} · cached` })));
  const overLimit = selectedNamespaces.length > 20 || selectedNodes.length > 20;
  const typeControl = (group: Group | "severity") => <DenseSelectField label={`${titles[group]} Type`} value={scoped[`${group}Type`]} sx={{ ml: "auto" }} onChange={event => editContext({ [`${group}Type`]: event.target.value })}>
    {(group === "severity" ? ["stackedHistogram", "lineHistogram", "stackedDelta"] as const : ["histogram", "stackedDelta"] as const).map(type => <MenuItem key={type} value={type}>{typeLabels[type]}</MenuItem>)}
  </DenseSelectField>;
  const controls = (group: Group, mode: HistoryNamespaceRanking, setMode: (mode: HistoryNamespaceRanking) => void, values: string[], setValues: (values: string[]) => void, choices: Option[]) => {
    const isTag = mode === "tag";
    const tagField = group === "nodes" ? "nodeTags" : "namespaceTags";
    const searchKey = `${group}:${mode}`;
    if (isTag) {
      values = scoped[tagField];
      choices = (tags?.definitions ?? []).map(tag => ({ key: tag.id, label: tag.name }));
      setValues = next => editContext({ [tagField]: next });
    }
    choices = historyOptions(choices.slice(0, 4096), values);
    if (group === "rules") choices = historyOptions(choices.map(option => ({ ...option, label: signalTypeLabel(option.key, ruleLabels) })), values);
    return <Box sx={{ display: "flex", flexWrap: "wrap", justifyContent: "flex-end", gap: 1, ml: "auto", width: "max-content", minWidth: 0, maxWidth: "100%", flex: "0 1 auto" }}>
    {typeControl(group)}
    <DenseSelectField label={`${titles[group]} Filter`} value={mode} onChange={e => {
      if (e.target.value === "tag") editContext({ [group === "nodes" ? "nodesMode" : "namespaceMode"]: "tag", [tagField]: scoped[tagField].filter(id => namespaceFeatures.tagIds.includes(id)) });
      else setMode(e.target.value as HistoryNamespaceRanking);
    }} sx={{ minWidth: 0, width: 165, flex: "0 0 auto", maxWidth: "100%" }}>
      {(historyNamespaceRankings(namespaceFeatures).filter(key => group === "namespaces" || key === "custom" || key === "top10" || (group === "nodes" && key === "tag"))).map(key => <MenuItem key={key} value={key}>{modeLabels[key as HistoryNamespaceRanking]}</MenuItem>)}
    </DenseSelectField>
    {(mode === "custom" || isTag) && <Autocomplete key={mode}
      slotProps={{ popper: { style: { width: "min(28rem, calc(100vw - 24px))" }, modifiers: [{ name: "preventOverflow", options: { padding: 12 } }] }, listbox: { sx: { overflowWrap: "anywhere" } } }}
      inputValue={search[searchKey] ?? ""} onInputChange={(_, value, reason) => { if (reason === "input" || reason === "clear") setSearch(old => ({ ...old, [searchKey]: value })); }} multiple disableCloseOnSelect size="small" options={choices} value={choices.filter(s => values.includes(s.key))} getOptionLabel={s => s.label} isOptionEqualToValue={(a, b) => a.key === b.key} getOptionDisabled={s => values.length >= 20 && !values.includes(s.key)} onChange={(_, value) => setValues(value.map(s => s.key))} sx={{ minWidth: 0, maxWidth: "100%", width: isTag ? 150 : 200, flex: "0 0 auto" }} renderInput={params => <TextField {...params} label={isTag ? (group === "nodes" ? "Node tags" : "Namespace tags") : `Select ${group === "rules" ? "signal types" : group}`} />} renderOption={(props, option, { selected }) => <li {...props} aria-label={option.label} key={option.key} title={option.label}><Checkbox checked={selected} tabIndex={-1} disableRipple slotProps={{ input: { "aria-label": option.label } }} sx={{ pointerEvents: "none" }} />{option.label}</li>} />}
  </Box>;
  };
  const timeControls = <>
      <DenseSelectField label="Period" value={days} onChange={e => {
        const nextDays = Number(e.target.value);
        setCappedHours(undefined);
        edit(old => ({ ...old, days: nextDays, hours: closestHistoryHours(nextDays, old.hours) }));
      }}>{historyPeriods.filter(period => period.days <= cap).map(period => <MenuItem key={period.days} value={period.days}>{period.days === 1 ? "24 hours" : `${period.days} days`}</MenuItem>)}</DenseSelectField>
      <DenseSelectField label="Detail" value={hours} onChange={e => {
        const nextHours = Number(e.target.value);
        if (capped) setCappedHours(nextHours);
        else edit(old => ({ ...old, hours: nextHours }));
      }}>
        {historyPeriod(days).hours.map(h => <MenuItem key={h} value={h}>{h < 1 ? `${h * 60} minutes` : h === 1 ? "Hourly" : h === 24 ? "Daily" : h < 24 ? `${h} hours` : `${h / 24} days`}</MenuItem>)}
      </DenseSelectField>
  </>;
  const groupControls = {
    timeControls,
    severity: typeControl("severity"),
    rules: controls("rules", rulesMode, mode => editContext({ rulesMode: normalizeHistoryContextPreferences({ rulesMode: mode }).rulesMode }), rules, rules => editContext({ rules }), mergeHistoryOptions(options.rules, inventory.rules)),
    nodes: controls("nodes", nodesMode, mode => editContext({ nodesMode: normalizeHistoryContextPreferences({ nodesMode: mode }).nodesMode }), nodes, nodes => editContext({ nodes }), nodeOptions),
    namespaces: controls("namespaces", namespacesMode, namespaceMode => editContext({ namespaceMode }), namespaces, namespaces => editContext({ namespaces }), namespaceOptions),
  };
  return <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
    {retention === "disabled" ? <Alert severity="info">Signal history is off for this context. Turn on Record signal history in Settings → Dataplane → History to see graphs.</Alert> : <>
    <DashboardToolbar tab="History" headerRef={setToolbar}>
      {timeControls}
      <InfoHint title="Signal counts are last observed values, not live readings. Partial values are subtotals; gaps mean no data, not zero. The 15- and 30-minute views use retained quarters only; hourly values never fill missing quarters. Stacked Delta shows additions above zero and removals below. Lighter segments show first-seen discoveries. Outlined bars count older undirected changes and group reclassifications, not additions. Top 10 ranks the chosen measure. Bars show when they were observed, not when they began." />
      {token && context && retention === "pending" && <DashboardLoadingStatus tab="History">Checking history settings…</DashboardLoadingStatus>}
    </DashboardToolbar>
    {nodesMode !== scoped.nodesMode && <Typography variant="caption">Saved Nodes Tag filter is unavailable; showing Top 10. Your saved selection is preserved.</Typography>}
    {nodesMode === "tag" && <Typography variant="caption">Node tags use direct assignments and name rules for cached nodes in this context, not historical tags or node metadata.</Typography>}
    {namespacesMode !== namespaceMode && <Typography variant="caption">Saved {modeLabels[namespaceMode]} filter is unavailable; showing Top 10. Your saved selection is preserved.</Typography>}
    {namespacesMode === "tag" && <Typography variant="caption">Tags use current cached namespace inventory, not historical tags.{!validInventory ? " Inventory unavailable for this context." : " Label/annotation rules require metadata present in that inventory."}</Typography>}
    {retention === "unavailable" && <Alert severity="warning" action={<AppButton variant="text" onClick={reload}>Retry retention</AppButton>}>Could not verify local History settings. Graphs are unavailable.</Alert>}
    {inventoryError && <Alert severity="warning" action={<AppButton variant="text" onClick={() => setChoicesRetry(v => v + 1)}>Retry choices</AppButton>}>Cached history choices unavailable: {inventoryError}</Alert>}
    {(inventory.truncated || catalogTruncated || options.truncated || nodeOptions.length > 4096 || namespaceOptions.length > 4096 || mergeHistoryOptions(options.rules, inventory.rules).length > 4096) && <Alert severity="warning">History choices reached the bounded catalog limit (4096 per group). Selected identities remain available.</Alert>}
    {overLimit && <Alert severity="warning">This {selectedNodes.length > 20 ? "node" : "namespace"} selection exceeds the API limit of 20. Choose fewer tags or use Custom to choose a smaller set; no series were silently omitted.</Alert>}
    {!token || !context ? <Alert severity="info">Sign in and select an active context to read history.</Alert> : canRead && <TrendRequest warm={warm} toolbar={toolbar} scoped={scoped} onNavigate={onNavigate} ruleLabels={ruleLabels} query={query} token={token} samplesPerBucket={samplesPerBucket} controls={groupControls} blocked={overLimit} onEvidence={evidence} onCatalogTruncated={setCatalogTruncated} />}
    </>}
  </Box>;
}
function TrendRequest({ warm, toolbar, scoped, onNavigate, ruleLabels, query, token, samplesPerBucket, controls, blocked, onEvidence, onCatalogTruncated }: { warm: React.RefObject<TrendSnapshot | null>; toolbar: HTMLElement | null; onNavigate?: HistoryNavigate; ruleLabels: ReadonlyMap<string, string>; query: TrendQuery; token: string; samplesPerBucket: number; scoped: HistoryContextPreferences; controls: Record<Group | "severity" | "timeControls", React.ReactNode>; blocked: boolean; onEvidence: (data: SignalTrends) => void; onCatalogTruncated: (value: boolean) => void }) {
  // One atomic endpoint snapshot, with structural sharing for unchanged plots.
  const identity = JSON.stringify(query);
  const [snapshot, setSnapshot] = useState<TrendSnapshot | null>(() => !blocked && warm.current && JSON.stringify(warm.current.query) === identity ? warm.current : null);
  const accepted = useRef(snapshot);
  const firstLoad = useRef(true);
  const [error, setError] = useState("");
  const [affected, setAffected] = useState<Group[]>([]);
  const [loading, setLoading] = useState(false);
  const data = snapshot?.query.resolutionMinutes === query.resolutionMinutes ? snapshot?.data : undefined;
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const initial = JSON.parse(identity) as TrendQuery;
    const previous = accepted.current;
    const commonChange = !previous || previous.query.resolutionMinutes !== initial.resolutionMinutes || previous.query.context !== initial.context || previous.query.from !== initial.from || previous.query.to !== initial.to;
    // Compare with the last accepted request, not the last attempted one: rapid
    // edits to different cards must keep BOTH selections pending until committed.
    const changed = commonChange ? [] : groups.filter(group => JSON.stringify([previous.query[`${group}Mode`], previous.query[group]]) !== JSON.stringify([initial[`${group}Mode`], initial[group]]));
    setAffected(changed); setError(""); setLoading(!blocked);
    if (commonChange) { accepted.current = null; setSnapshot(null); }
    if (blocked) { warm.current = null; return; }
    let current = true, controller: AbortController | undefined, timer: ReturnType<typeof setTimeout> | undefined;
    const load = async (rolling = false) => {
      if (!current || document.visibilityState === "hidden" || controller) return;
      const request = new AbortController(); controller = request;
      const expected = rolling || commonChange ? { ...initial, ...trendWindow((Date.parse(initial.to) - Date.parse(initial.from)) / 86400000, Date.now(), initial.resolutionMinutes) }
        : !commonChange && previous ? { ...initial, from: previous.data.from, to: previous.data.to } : initial;
      try {
        const raw = await apiGetWithContext<unknown>(trendURL(expected), token, expected.context, { signal: request.signal });
        if (!current || request.signal.aborted) return;
        const next = parseSignalTrends(raw, expected);
        const old = accepted.current?.data;
        // All metadata and changed values come from this response generation.
        // Reusing equal arrays prevents unrelated MUI chart input/hover resets.
        if (old) for (const group of ["severity", ...groups] as const) {
          if (JSON.stringify(old[group]) === JSON.stringify(next[group])) next[group] = old[group];
        }
        const value = { data: next, query: initial };
        warm.current = value;
        accepted.current = value; setSnapshot(value); setError(""); setAffected([]);
        onEvidence(next); onCatalogTruncated(!!next.catalog?.truncated);
      } catch (cause) {
        if (current && !request.signal.aborted) {
          const status = (cause as { status?: number })?.status;
          const off = status === 409;
          // Denial applies to the whole snapshot, not just the pending selection.
          if (off || status === 401 || status === 403) {
            warm.current = null; accepted.current = null; setSnapshot(null); setAffected([]);
          }
          setError(off ? "Signal history is off. Turn on Record signal history in Settings → Dataplane → History." : historyError(cause));
        }
      } finally {
        if (controller === request) controller = undefined;
        if (current && !request.signal.aborted) {
          setLoading(false);
          if (!document.hidden) timer = setTimeout(() => { void load(true); }, 60000);
        }
      }
    };
    void load(firstLoad.current);
    firstLoad.current = false;
    return () => { current = false; clearTimeout(timer); controller?.abort(); };
  }, [identity, token, retry, blocked, onEvidence, onCatalogTruncated, warm]);
  const warning = error && <Alert severity="warning" action={<AppButton variant="text" onClick={() => setRetry(v => v + 1)}>Retry signals</AppButton>}>{error}</Alert>;
  const card = (title: string, actions: React.ReactNode, graph: React.ReactNode, group?: Group) => <HistoryChartCard title={title} actions={actions} timeControls={controls.timeControls}>
    <Box sx={{ position: "relative" }}>
      {blocked && group && (!snapshot || query[group].length > 20 ||
        snapshot.query[`${group}Mode`] !== query[`${group}Mode`] ||
        JSON.stringify(snapshot.query[group]) !== JSON.stringify(query[group]))
        ? <Typography variant="body2">Chart unavailable until the selection is within the limit.</Typography>
        : graph}
      {group && affected.includes(group) && loading && <Typography role="status" aria-label={`${title} loading`} variant="caption" sx={{ position: "absolute", top: 0, right: 0, bgcolor: "background.paper" }}>Loading {title.toLowerCase()}…</Typography>}
    </Box>
    {group && affected.includes(group) && warning}
  </HistoryChartCard>;
  // Rankings can omit every series. The unfiltered severity timeline still
  // describes observation and transition coverage for the accepted period.
  const changesEmptyText = useMemo(() => {
    if (!data) return undefined;
    const asOf = Date.parse(data.asOf || data.to);
    const points = data.severity[0].points.filter(p => Date.parse(p.at) < asOf);
    if (points.length && points.every(p => p.reason === "no-sample" && p.counts === null && p.sampleAt === "0001-01-01T00:00:00Z")) return "No observations available for this period.";
    if (!points.length || points.some(p => p.changesCoverage !== "complete" || p.carriedForward)) return "No changes or first-seen signals recorded. Coverage is incomplete or unknown.";
    return "No changes or first-seen signals recorded in this period.";
  }, [data]);
  const graph = (group: Group | "severity", title: string) => <HistoryGraph hasSnapshot={!!data} onNavigate={onNavigate} emptyText={group !== "severity" && snapshot?.query[`${group}Mode`] === "topChanges10" ? changesEmptyText : undefined} type={scoped[`${group}Type`]} title={title} group={group} series={data?.[group] || emptySeries} mode={group === "severity" ? "custom" : (snapshot?.query || query)[`${group}Mode`]} ruleLabels={group === "rules" ? ruleLabels : undefined} from={data?.from || query.from} to={data?.to || query.to} hours={samplesPerBucket} />;
  return <>
    {!affected.length && warning}
    {toolbar && !data && !error && !blocked && createPortal(<DashboardLoadingStatus tab="History">Loading signal trends…</DashboardLoadingStatus>, toolbar)}
    <Box sx={{ display: "grid", gridTemplateColumns: { xs: "minmax(0, 1fr)", lg: "repeat(2, minmax(0, 1fr))" }, gap: 1 }}>
      {card("Severity", controls.severity, graph("severity", "Severity"))}
      {card("Signal types", controls.rules, graph("rules", "Signal types"), "rules")}
      {card("Nodes", controls.nodes, graph("nodes", "Nodes"), "nodes")}
      {card("Namespaces", controls.namespaces, graph("namespaces", "Namespaces"), "namespaces")}
    </Box>
    {data && <Diagnostics data={data} />}
  </>;
}
const groups: Group[] = ["rules", "nodes", "namespaces"];
const emptySeries: TrendSeries[] = [];
type TrendSnapshot = { data: SignalTrends; query: TrendQuery };
const HistoryGraph = React.memo(function HistoryGraph({ hasSnapshot, onNavigate, title, group, series, mode, type, ruleLabels, from, to, hours, emptyText }: { hasSnapshot: boolean; onNavigate?: HistoryNavigate; emptyText?: string; title: string; group: Group | "severity"; series: TrendSeries[]; mode: TrendMode; type: SeverityChartType | HistoryChartType; ruleLabels?: ReadonlyMap<string, string>; from: string; to: string; hours: number }) {
  // A ranked snapshot belongs to its accepted metric until the replacement arrives.
  const delta = group !== "severity" && mode.startsWith("top") ? mode === "topChanges10" : type === "stackedDelta";
  const lines = useMemo(() => group === "severity"
    ? (["high", "medium", "low"] as const).map((metric, i) => ({ key: metric, label: ["High", "Medium", "Low"][i], color: ["#d94b48", "#c69212", "#2688ce"][i], metric: delta ? (["deltaHigh", "deltaMedium", "deltaLow"] as const)[i] : metric, points: series[0]?.points || [] }))
    : trendLines(series, mode, delta ? "changes" : "active").map(line => group === "rules" && ruleLabels ? { ...line, label: signalTypeLabel(line.key, ruleLabels) } : line), [group, series, mode, delta, ruleLabels]);
  return <SignalTrendsChart hasSnapshot={hasSnapshot} group={group} onNavigate={onNavigate} emptyText={emptyText} title={title} kind={delta ? "stacked-bar" : type === "stackedHistogram" ? "stacked-area" : "line"} preserveZero={group === "severity" || (delta && !mode.startsWith("top"))} lines={lines} from={from} to={to} hours={hours} />;
});
function Diagnostics({ data }: { data: SignalTrends }) {
  const d = data.diagnostics;
  const storage = historyStorage(d);
  const captureCopy = useDashboardCaptureCopy();
  const scopesLabel = captureCopy ? "Areas checked" : "Scopes";
  const scopesTitle = captureCopy
    ? "Checked / eligible areas in the last stored observation, not a live cluster reading"
    : "Evaluated / eligible scopes in the last stored observation, not live cluster coverage";
  return <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.75 }} aria-label="History diagnostics">
    <Chip size="small" label={`Last observation ${sampleLabel(d.lastSample)}`} title={`Source ${sampleLabel(d.sourceAt)}; age ${d.sourceAgeSeconds === null ? "unknown" : `${d.sourceAgeSeconds}s`}`} />
    {d.coalesced !== undefined && <Chip size="small" label={`Coalesced ${d.coalesced}`} color={d.coalesced ? "warning" : "default"} />}
    {d.overflow !== undefined && <Chip size="small" label={`Queue overflow ${d.overflow}`} color={d.overflow ? "warning" : "default"} />}
    <Chip size="small" label={`${scopesLabel} ${d.evaluatedScopes}/${d.eligibleScopes}`} color={d.evaluatedScopes < d.eligibleScopes ? "warning" : "default"} title={scopesTitle} />
    {d.capLosses > 0 && <Chip size="small" label={`Cap losses ${d.capLosses}`} color="warning" title="History limits omitted data from the last stored observation" />}
    <Chip size="small" label={storage.label} title={storage.title} />
  </Box>;
}
