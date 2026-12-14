import { useDashboardCaptureCopy } from "./dashboardCaptureCopy";
import React, { useMemo, useState } from "react";
import {
  Box,
  Chip,
  LinearProgress,
  Paper,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TablePagination,
  TableRow,
  TableSortLabel,
  Typography,
} from "@mui/material";
import InfoOutlinedIcon from "@mui/icons-material/InfoOutlined";
import SearchOutlinedIcon from "@mui/icons-material/SearchOutlined";
import type {
  ApiDashboardClusterResponse,
  DashboardSignalFilter,
  DashboardSignalItem,
  DashboardSignalsPanel as DashboardSignalsPanelData,
} from "../../../types/api";
import { dashboardCardSx, dashboardPanelSectionSx, PanelTitle } from "./DashboardPanel";
import ScopedCountChip from "../../shared/ScopedCountChip";
import StatusChip from "../../shared/StatusChip";
import OverflowTooltip from "../../shared/OverflowTooltip";
import ResourceTerminalAction, { resourceDraft } from "../../activity/ResourceTerminalAction";
import SignalActions from "../../shared/SignalActions";
import SignalInvestigationDialog from "../../shared/SignalInvestigationDialog";
import SignalMemoryHint from "../../shared/SignalMemoryHint";
import { AppButton, AppIconButton } from "../../shared/AppActions";
import { signalWithHistoryKey } from "../../shared/signalIdentity";
import {
  signalCalculatedText,
  signalFirstSeenText,
  signalLastSeenText,
  signalSeverityColor,
} from "../../shared/signalFormat";
import type { InspectTarget } from "./dashboardTypes";
import { nodeFilterLabel } from "./historyDrilldown";
import SignalFilterToolbar from "./SignalFilterToolbar";
import type { ListResourceKey } from "../../../utils/k8sResources";
import { useActiveContext } from "../../../activeContext";
import { dispatchApplyFocusedResourceView } from "../../../focusedResourceViews";

type DerivedData = NonNullable<NonNullable<ApiDashboardClusterResponse["item"]>["derived"]>;

type DerivedSignalRow = {
  key: string;
  type: "nodes" | "helm";
  kindLabel: string;
  primary: string;
  secondary: string;
  metric: string;
  signals: number;
  severity: string;
  target: InspectTarget;
};

// ---- pure helpers --------------------------------------------------------

function severityColor(severity: string): "error" | "warning" | "info" | "default" {
  if (severity === "high") return "error";
  if (severity === "medium") return "warning";
  if (severity === "low") return "info";
  return "default";
}

function signalLocation(f: DashboardSignalItem): string {
  if (f.scopeLocation) return `${f.scope || "scope"}: ${f.scopeLocation}`;
  if (f.namespace) return `namespace: ${f.namespace}`;
  if (f.scope) return f.scope;
  return "-";
}

function signalResourceName(f: DashboardSignalItem): string {
  return f.resourceName || f.name || f.namespace || f.kind;
}

function suppressionModeLabel(signal: DashboardSignalItem): string {
  return signal.suppression?.mode === "until_changed" ? "Until changed" : "Snoozed";
}

function suppressionExpiryLabel(signal: DashboardSignalItem): string {
  const expiresAt = signal.suppression?.expiresAt;
  return expiresAt ? new Date(expiresAt * 1000).toLocaleString() : "";
}

function isTagSignalFilter(filter: string): boolean {
  return filter.startsWith("tag:");
}

function compactKindLabel(kind: string): string {
  switch (kind) {
    case "HorizontalPodAutoscaler": return "HPA";
    case "PersistentVolumeClaim": return "PVC";
    case "PersistentVolume": return "PV";
    case "ServiceAccount": return "SA";
    default: return kind;
  }
}

function signalKindLabel(signal: DashboardSignalItem): string {
  return signal.kindLabel || compactKindLabel(signal.resourceKind || signal.kind);
}

function signalSortDirection(sort: string, descValue: string, ascValue: string): "asc" | "desc" | undefined {
  if (sort === descValue) return "desc";
  if (sort === ascValue) return "asc";
  return undefined;
}

function signalSortNext(sort: string, descValue: string, ascValue: string): string {
  if (sort === descValue) return ascValue;
  return descValue;
}

export function inspectTargetFromSignal(f: DashboardSignalItem): InspectTarget | null {
  const namespace = f.namespace || "";
  const name = f.name || (f.kind === "Namespace" ? namespace : "");
  if (!namespace || !name) return null;
  switch (f.kind) {
    case "Namespace":
    case "Pod":
    case "Job":
    case "CronJob":
    case "HorizontalPodAutoscaler":
    case "ConfigMap":
    case "Secret":
    case "ServiceAccount":
    case "PersistentVolumeClaim":
    case "HelmRelease":
    case "Service":
    case "Ingress":
    case "NetworkPolicy":
    case "Role":
    case "RoleBinding":
    case "ResourceQuota":
    case "LimitRange":
      return { kind: f.kind, namespace, name };
    default:
      return null;
  }
}

function signalHasFocusHint(signal: DashboardSignalItem): signal is DashboardSignalItem & { focus: NonNullable<DashboardSignalItem["focus"]> } {
  return !!signal.focus?.resource;
}

function signalFilterLabel(filter: string): string {
  if (filter.startsWith("node:")) return nodeFilterLabel(filter);
  if (isTagSignalFilter(filter)) return filter.slice(4);
  switch (filter) {
    case "namespace_recent:all": return "Recent: All";
    case "namespace_favourite:all": return "Favourites: All";
    case "all": return "All";
    case "top": return "Top priority";
    case "newest": return "Newest";
    case "open": return "Open";
    case "acknowledged": return "Acknowledged";
    case "high": return "High severity";
    case "medium": return "Medium severity";
    case "low": return "Low severity";
    default:
      if (filter.startsWith("kind:")) return compactKindLabel(filter.slice(5));
      if (filter.startsWith("signal:")) return filter.slice(7).replace(/_/g, " ");
      if (filter.startsWith("namespace:")) return filter.slice(10);
      return compactKindLabel(filter);
  }
}

function fallbackSignalFilters(panel: DashboardSignalsPanelData | undefined, topCount: number): DashboardSignalFilter[] {
  return [
    { id: "all", label: "All", count: panel?.total ?? 0, category: "priority" },
    { id: "top", label: "Top priority", count: topCount, category: "priority" },
    { id: "newest", label: "Newest", count: topCount, category: "priority" },
    { id: "open", label: "Open", count: panel?.items?.filter((signal) => !signal.acknowledged).length ?? 0, category: "acknowledgement" },
    { id: "acknowledged", label: "Acknowledged", count: panel?.items?.filter((signal) => signal.acknowledged).length ?? 0, category: "acknowledgement" },
    { id: "high", label: "High severity", count: panel?.high ?? 0, category: "severity", severity: "high" },
    { id: "medium", label: "Medium severity", count: panel?.medium ?? 0, category: "severity", severity: "medium" },
    { id: "low", label: "Low severity", count: panel?.low ?? 0, category: "severity", severity: "low" },
  ];
}

// ---- sub-components ------------------------------------------------------

const panelSx = {
  ...dashboardCardSx,
  height: "100%",
  display: "flex",
  flexDirection: "column",
  gap: 1.5,
};

const signalTableSx = {
  tableLayout: "fixed",
  width: "100%",
  minWidth: { xs: 760, md: "100%" },
  "& .MuiTableCell-root": {
    py: 0.65,
    verticalAlign: "top",
    minWidth: 0,
  },
  "& .MuiTableHead-root .MuiTableCell-root": {
    color: "text.secondary",
    fontSize: 12,
    fontWeight: 700,
  },
};

const statusCellSx = { pl: 0, width: 212, whiteSpace: "nowrap" };
const kindCellSx = { width: { xs: 116, lg: 132, xl: 148 } };
const resourceCellSx = { width: { xs: 220, md: "30%", xl: "34%" }, minWidth: 0 };
const detailCellSx = { width: "auto", minWidth: 0 };
const seenCellSx = { display: { xs: "none", lg: "table-cell" }, width: { lg: 108, xl: 116 }, whiteSpace: "nowrap" };
const lastSeenCellSx = { display: { xs: "none", lg: "table-cell" }, pr: 0, width: { lg: 108, xl: 116 }, whiteSpace: "nowrap" };
const signalTableContainerSx = {
  maxWidth: "100%",
  overflowX: "auto",
  scrollbarGutter: "stable",
};

function TruncatedText({
  children,
  title,
  variant = "body2",
  color,
  fontWeight,
}: {
  children: React.ReactNode;
  title: string;
  variant?: "body2" | "caption";
  color?: string;
  fontWeight?: number;
}) {
  return (
    <Typography component="div" variant={variant} color={color} sx={{ minWidth: 0, fontWeight }}>
      <OverflowTooltip title={title}>{children}</OverflowTooltip>
    </Typography>
  );
}

function derivedMatchesQuery(row: DerivedSignalRow, query: string): boolean {
  if (!query) return true;
  return (
    row.kindLabel.toLowerCase().includes(query) ||
    row.primary.toLowerCase().includes(query) ||
    row.secondary.toLowerCase().includes(query) ||
    row.metric.toLowerCase().includes(query) ||
    row.type.includes(query)
  );
}

function derivedFilterMatches(row: DerivedSignalRow, filter: string): boolean {
  switch (filter) {
    case "derived":
      return true;
    case "derived:nodes":
      return row.type === "nodes";
    case "derived:helm":
      return row.type === "helm";
    case "derived:signals":
      return row.signals > 0;
    default:
      return false;
  }
}

// ---- exported component --------------------------------------------------

type Props = {
  sourceContext?: string;
  token: string;
  signalPanel: DashboardSignalsPanelData | undefined;
  signalFilter: string;
  signalFilters?: string[];
  combinedSignalFilters?: boolean;
  onSignalFilterChange: (filter: string) => void;
  signalsQuery: string;
  onSignalsQueryChange: (q: string) => void;
  signalsSort: string;
  onSignalsSortChange: (sort: string) => void;
  signalsPage: number;
  onSignalsPageChange: (page: number) => void;
  signalsRowsPerPage: number;
  onSignalsRowsPerPageChange: (n: number) => void;
  restartElevatedThreshold?: number;
  onInspect: (target: InspectTarget) => void;
  derived?: DerivedData;
  facetsStale?: boolean;
  loading?: boolean;
};

export default function DashboardSignalsPanel({
  sourceContext,
  token,
  signalPanel,
  signalFilter,
  signalFilters,
  combinedSignalFilters = false,
  onSignalFilterChange,
  signalsQuery,
  onSignalsQueryChange,
  signalsSort,
  onSignalsSortChange,
  signalsPage,
  onSignalsPageChange,
  signalsRowsPerPage,
  onSignalsRowsPerPageChange,
  onInspect,
  derived,
  facetsStale = false,
  loading = false,
}: Props) {
  const activeContext = useActiveContext();
  const captureCopy = useDashboardCaptureCopy();
  const [investigationSignal, setInvestigationSignal] = useState<DashboardSignalItem | null>(null);
  const [showSuppressed, setShowSuppressed] = useState(false);
  const topSignals = useMemo(() => signalPanel?.top || [], [signalPanel?.top]);
  const visibleSignals = useMemo(() => signalPanel?.items || [], [signalPanel?.items]);
  const suppressedSignals = useMemo(() => signalPanel?.suppressedItems || [], [signalPanel?.suppressedItems]);
  const suppressedSummary = signalPanel?.suppressed;
  const suppressedTotal = suppressedSummary?.total || 0;
  const selectedSignalFilters = useMemo(
    () => (signalFilters && signalFilters.length > 0 ? signalFilters : [signalFilter].filter(Boolean)),
    [signalFilter, signalFilters],
  );
  const derivedRows = useMemo<DerivedSignalRow[]>(() => {
    if (!derived) return [];
    const nodeRows = (derived.nodes.nodes || []).map((node) => ({
      type: "nodes" as const,
      key: `node/${node.name}`,
      kindLabel: "Node",
      primary: node.name,
      secondary: `${node.namespaceCount} namespace${node.namespaceCount === 1 ? "" : "s"} · ${node.runningPods}/${node.pods} running`,
      metric: `${node.restartCount} restarts · ${node.elevatedRestartPods} elevated`,
      signals: node.problematicPods,
      severity: node.severity,
      target: { kind: "Node" as const, namespace: "", name: node.name },
    }));
    const chartRows = (derived.helmCharts.charts || []).map((chart) => {
      const versionLabel =
        chart.versions && chart.versions.length > 1
          ? `${chart.versions.length} versions`
          : chart.versions?.[0]?.chartVersion || "unknown version";
      return {
        type: "helm" as const,
        key: `helm/${chart.chartName}`,
        kindLabel: "Helm chart",
        primary: chart.chartName,
        secondary: `${versionLabel} · ${chart.namespaceCount} namespace${chart.namespaceCount === 1 ? "" : "s"}`,
        metric: `${chart.releases} release${chart.releases === 1 ? "" : "s"}`,
        signals: chart.needsAttention || 0,
        severity: chart.needsAttention ? "medium" : "low",
        target: {
          kind: "HelmChart" as const,
          namespace: "",
          name: chart.chartName,
          chart: {
            chartName: chart.chartName,
            chartVersion:
              chart.versions && chart.versions.length > 1
                ? "multiple"
                : chart.versions?.[0]?.chartVersion || "",
            appVersion:
              chart.versions && chart.versions.length > 1
                ? "multiple"
                : chart.versions?.[0]?.appVersion || "",
            releases: chart.releases,
            namespaces: chart.namespaces || [],
            statuses: chart.statuses,
            needsAttention: chart.needsAttention,
            versions: chart.versions,
            derived: true,
            derivedSource: derived.helmCharts.meta.source,
            derivedCoverage: derived.helmCharts.meta.coverage,
            derivedNote: derived.helmCharts.meta.note,
          },
        },
      };
    });
    return [...nodeRows, ...chartRows];
  }, [derived]);
  const derivedFilter = selectedSignalFilters.length === 1 && selectedSignalFilters[0].startsWith("derived");
  const activeDirectSignalFilters = derivedFilter
    ? []
    : selectedSignalFilters.filter((filter) => filter !== "top");
  const visibleDerivedRows = useMemo(() => {
    if (!derivedFilter) return [];
    const q = signalsQuery.trim().toLowerCase();
    return derivedRows
      .filter((row) => derivedFilterMatches(row, selectedSignalFilters[0] || signalFilter))
      .filter((row) => derivedMatchesQuery(row, q));
  }, [derivedFilter, derivedRows, selectedSignalFilters, signalFilter, signalsQuery]);
  const pagedDerivedRows = visibleDerivedRows.slice(
    signalsPage * signalsRowsPerPage,
    signalsPage * signalsRowsPerPage + signalsRowsPerPage,
  );
  const visibleSignalsTotal = derivedFilter
    ? visibleDerivedRows.length
    : signalPanel?.itemsTotal ?? visibleSignals.length;
  function focusSignalList(signal: DashboardSignalItem) {
    if (!signalHasFocusHint(signal)) return;
    dispatchApplyFocusedResourceView({
      context: activeContext,
      namespace: signal.focus.namespace,
      resource: signal.focus.resource as ListResourceKey,
      filter: signal.focus.filter || signal.resourceName || signal.name || signal.namespace || "",
      label: signal.focus.label || signal.resourceName || signal.name || signal.namespace || "",
      source: "dashboard-signal",
    });
  }
  const derivedProblemRows = derivedRows.filter((row) => row.signals > 0).length;
  const quickFilters: DashboardSignalFilter[] = [
    ...(signalPanel?.filters && signalPanel.filters.length > 0
      ? signalPanel.filters
      : fallbackSignalFilters(signalPanel, topSignals.length)),
    ...(derivedRows.length > 0
      ? [
          { id: "derived", label: "All derived", count: derivedRows.length, category: "derived" },
          { id: "derived:nodes", label: "Nodes", count: derived?.nodes.total ?? 0, category: "derived" },
          { id: "derived:helm", label: "Helm charts", count: derived?.helmCharts.total ?? 0, category: "derived" },
          { id: "derived:signals", label: "With signals", count: derivedProblemRows, category: "derived", severity: derivedProblemRows > 0 ? "medium" : undefined },
        ]
      : []),
  ];
  const selectedFilterLabel =
    activeDirectSignalFilters.length > 0
      ? activeDirectSignalFilters
          .map((filter) => quickFilters.find((f) => f.id === filter)?.label || signalFilterLabel(filter))
          .join(" + ")
      : quickFilters.find((f) => f.id === signalFilter)?.label || signalFilterLabel(signalFilter);

  const searchInput = React.useRef<HTMLInputElement>(null);
  const changeSearch = (query: string) => {
    onSignalsQueryChange(query);
    onSignalsPageChange(0);
  };
  const emptyResults = loading ? null : (
    <Box sx={{ display: "flex", alignItems: "center", flexWrap: "wrap", columnGap: 1 }}>
      <Typography variant="body2" color="text.secondary">
        {derivedFilter ? "No derived rows match this filter." : "No cached-scope signals for this filter."}
      </Typography>
      {signalsQuery.trim() && (
        <AppButton variant="text" onClick={() => { searchInput.current?.focus(); changeSearch(""); }}>Clear search</AppButton>
      )}
    </Box>
  );

  return (
    <Paper variant="outlined" sx={panelSx}>
      <Box sx={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 0.5 }}>
        <PanelTitle title="Signals"
          hint={
            signalPanel?.note ||
            (captureCopy
              ? "Filter the list by category. Top priority shows a limited set; category totals count matching findings in cached data."
              : "Choose a filter to narrow the list. Top priority is capped; category counts reflect matching cached-scope signals.")
          }
        />
        {suppressedTotal > 0 ? (
          <AppButton
            size="small"
            variant="text"
            aria-expanded={showSuppressed}
            aria-controls="dashboard-suppressed-signals"
            onClick={() => setShowSuppressed((current) => !current)}
            sx={{ ml: 0.5, textTransform: "none" }}
          >
            {showSuppressed ? "Hide" : "Show"} suppressed ({suppressedTotal} total
            {suppressedSummary?.snoozed ? ` · ${suppressedSummary.snoozed} snoozed` : ""}
            {suppressedSummary?.untilChanged ? ` · ${suppressedSummary.untilChanged} until changed` : ""})
          </AppButton>
        ) : null}
      </Box>

      <Box sx={{ ...dashboardPanelSectionSx, flex: 1 }}>
        <SignalFilterToolbar facetsStale={facetsStale} filters={quickFilters} selected={selectedSignalFilters}
          combined={combinedSignalFilters} labelFor={signalFilterLabel} onSelect={onSignalFilterChange}
          searchInputRef={searchInput} query={signalsQuery} onQuery={changeSearch} />
        <Box sx={{ my: 1 }}>
          <Typography variant="caption" color="text.secondary" sx={{ flex: 1 }}>
            {loading
              ? "Loading matching signals..."
              : `Showing ${derivedFilter ? pagedDerivedRows.length : visibleSignals.length} of ${visibleSignalsTotal} ${selectedFilterLabel.toLowerCase()} ${derivedFilter ? "row" : "signal"}${visibleSignalsTotal === 1 ? "" : "s"}.`}
          </Typography>
        </Box>
        {loading ? <LinearProgress sx={{ mb: 1 }} /> : null}

        {derivedFilter ? (
          pagedDerivedRows.length === 0 ? (
            emptyResults
          ) : (
            <TableContainer sx={signalTableContainerSx}>
              <Table size="small" sx={signalTableSx}>
                <TableHead>
                  <TableRow>
                    <TableCell sx={statusCellSx}>Status</TableCell>
                    <TableCell sx={kindCellSx}>Kind</TableCell>
                    <TableCell sx={resourceCellSx}>Resource</TableCell>
                    <TableCell sx={detailCellSx}>Details</TableCell>
                    <TableCell sx={seenCellSx}>First seen</TableCell>
                    <TableCell sx={lastSeenCellSx}>Last verified</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {pagedDerivedRows.map((row) => (
                    <TableRow key={row.key} hover onClick={() => onInspect(row.target)} sx={{ cursor: "pointer" }}>
                      <TableCell sx={statusCellSx}>
                        <StatusChip
                          size="small"
                          color={row.signals > 0 ? severityColor(row.severity) : "default"}
                          label={row.signals > 0 ? row.severity : "ok"}
                        />
                      </TableCell>
                      <TableCell sx={kindCellSx}>
                        <Chip size="small" variant="outlined" label={row.kindLabel} sx={{ maxWidth: "100%" }} />
                      </TableCell>
                      <TableCell sx={resourceCellSx}>
                        <TruncatedText title={row.primary} fontWeight={600}>
                          {row.primary}
                        </TruncatedText>
                        <TruncatedText title={row.secondary} variant="caption" color="text.secondary">
                          {row.secondary}
                        </TruncatedText>
                      </TableCell>
                      <TableCell sx={detailCellSx}>
                        {row.signals > 0 ? (
                          <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, flexWrap: "wrap" }}>
                            <ScopedCountChip
                              size="small"
                              color={severityColor(row.severity)}
                              label="Signals"
                              count={row.signals}
                            />
                            <Typography variant="body2" sx={{ fontWeight: 600, overflowWrap: "anywhere" }}>
                              {row.metric}
                            </Typography>
                          </Box>
                        ) : (
                          <Typography variant="body2" sx={{ fontWeight: 600 }}>
                            No signals
                          </Typography>
                        )}
                        <Typography variant="caption" color="text.secondary" sx={{ display: "block" }}>
                          {row.signals > 0 ? "" : `${row.metric} · `}
                          Derived from cached {row.type === "nodes" ? "node and pod" : "Helm release"} data
                        </Typography>
                      </TableCell>
                      <TableCell sx={seenCellSx}>
                        <Typography variant="caption" color="text.secondary">
                          -
                        </Typography>
                      </TableCell>
                      <TableCell sx={lastSeenCellSx}>
                        <Typography variant="caption" color="text.secondary">
                          -
                        </Typography>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          )
        ) : visibleSignals.length === 0 ? (
          emptyResults
        ) : (
          <TableContainer sx={signalTableContainerSx}>
            <Table size="small" sx={signalTableSx}>
              <TableHead>
                <TableRow>
                  <TableCell sx={statusCellSx}>Status</TableCell>
                  <TableCell sx={kindCellSx}>Kind</TableCell>
                  <TableCell sx={resourceCellSx}>Resource</TableCell>
                  <TableCell sx={detailCellSx}>Details</TableCell>
                  <TableCell sx={seenCellSx} sortDirection={signalSortDirection(signalsSort, "discovered_desc", "discovered_asc")}>
                    <TableSortLabel
                      active={signalsSort === "discovered_desc" || signalsSort === "discovered_asc"}
                      direction={signalSortDirection(signalsSort, "discovered_desc", "discovered_asc") || "desc"}
                      onClick={() => {
                        onSignalsSortChange(signalSortNext(signalsSort, "discovered_desc", "discovered_asc"));
                        onSignalsPageChange(0);
                      }}
                    >
                      First seen
                    </TableSortLabel>
                  </TableCell>
                  <TableCell
                    sx={lastSeenCellSx}
                    sortDirection={signalSortDirection(signalsSort, "last_seen_desc", "last_seen_asc")}
                  >
                    <TableSortLabel
                      active={signalsSort === "last_seen_desc" || signalsSort === "last_seen_asc"}
                      direction={signalSortDirection(signalsSort, "last_seen_desc", "last_seen_asc") || "desc"}
                      onClick={() => {
                        onSignalsSortChange(signalSortNext(signalsSort, "last_seen_desc", "last_seen_asc"));
                        onSignalsPageChange(0);
                      }}
                    >
                      Last verified
                    </TableSortLabel>
                  </TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
              {visibleSignals.map((f) => {
                const explanation = signalCalculatedText(f);
                const verifiedPod = f.kind !== "Pod" || (sourceContext && sourceContext === activeContext &&
                  (!f.resourceKind || f.resourceKind === f.kind) && (!f.resourceName || f.resourceName === f.name) &&
                  resourceDraft(f.kind, f.namespace, f.name));
                const target = verifiedPod ? inspectTargetFromSignal(f) : null;
                const actionableSignal = signalWithHistoryKey(f);
                return (
                  <TableRow
                    key={`${f.kind}/${f.namespace || ""}/${f.name || ""}/${f.reason}`}
                    hover={!!target}
                    onClick={() => {
                      if (target) onInspect(target);
                    }}
                    sx={target ? { cursor: "pointer" } : undefined}
                  >
                    <TableCell sx={statusCellSx}>
                      <Box sx={{ display: "flex", alignItems: "center", gap: 0.5, flexWrap: "nowrap" }}>
                        <StatusChip size="small" color={signalSeverityColor(f.severity)} label={f.severity} />
                        <SignalActions token={token} signal={actionableSignal} onInvestigate={setInvestigationSignal} />
                        {token && target?.kind === "Pod" && (
                          <ResourceTerminalAction compact context={sourceContext} {...target} />
                        )}
                        {signalHasFocusHint(f) ? (
                          <AppIconButton
                            label="Open focused resource list"
                            tooltip="Open focused resource list"
                            size="small"
                            sx={{ p: 0.25 }}
                            onClick={(event) => {
                              event.stopPropagation();
                              focusSignalList(f);
                            }}
                          >
                            <SearchOutlinedIcon fontSize="inherit" />
                          </AppIconButton>
                        ) : null}
                      </Box>
                    </TableCell>
                    <TableCell sx={kindCellSx}>
                      <Chip
                        size="small"
                        variant="outlined"
                        label={signalKindLabel(f)}
                        title={f.resourceKind || f.kind}
                        sx={{ maxWidth: "100%" }}
                      />
                    </TableCell>
                    <TableCell sx={resourceCellSx}>
                      <TruncatedText title={signalResourceName(f)} fontWeight={600}>
                        {signalResourceName(f)}
                      </TruncatedText>
                      <TruncatedText title={signalLocation(f)} variant="caption" color="text.secondary">
                        {signalLocation(f)}
                      </TruncatedText>
                    </TableCell>
                    <TableCell sx={detailCellSx}>
                      <Box sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>
                        <Typography variant="body2" sx={{ fontWeight: 600, overflowWrap: "anywhere" }}>
                          {f.reason}
                        </Typography>
                        {explanation && (
                          <AppIconButton describeChild tooltip={explanation}
                            size="small"
                            label={`Explain ${f.reason}`}
                            sx={{ p: 0.25 }}
                            onClick={(event) => event.stopPropagation()}
                          >
                            <InfoOutlinedIcon fontSize="inherit" />
                          </AppIconButton>
                        )}
                      </Box>
                      <SignalMemoryHint signal={f} fullRow />
                    </TableCell>
                    <TableCell sx={seenCellSx}>
                      <Typography variant="caption" color="text.secondary">
                        {signalFirstSeenText(f)}
                      </Typography>
                    </TableCell>
                    <TableCell sx={lastSeenCellSx}>
                      <Typography variant="caption" color="text.secondary">
                        {signalLastSeenText(f)}
                      </Typography>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          </TableContainer>
        )}

        {visibleSignalsTotal > 0 ? (
          <TablePagination
            component="div"
            count={visibleSignalsTotal}
            page={signalsPage}
            rowsPerPage={signalsRowsPerPage}
            rowsPerPageOptions={[10, 25, 50, 100]}
            onPageChange={(_, page) => onSignalsPageChange(page)}
            onRowsPerPageChange={(e) => {
              onSignalsRowsPerPageChange(Number(e.target.value));
              onSignalsPageChange(0);
            }}
            sx={{ borderTop: "1px solid var(--panel-border)", mt: 1 }}
          />
        ) : null}
      </Box>
      {showSuppressed && suppressedTotal > 0 ? (
        <Box id="dashboard-suppressed-signals" sx={dashboardPanelSectionSx}>
          <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
            Suppressed signals
          </Typography>
          {suppressedTotal > suppressedSignals.length ? (
            <Typography variant="caption" color="text.secondary" sx={{ display: "block", mt: 0.25 }}>
              Showing {suppressedSignals.length} of {suppressedTotal} suppressed.
            </Typography>
          ) : null}
          <TableContainer sx={{ ...signalTableContainerSx, mt: 1, maxHeight: 360 }}>
            <Table size="small" stickyHeader sx={signalTableSx}>
              <TableHead>
                <TableRow>
                  <TableCell sx={statusCellSx}>Status</TableCell>
                  <TableCell sx={kindCellSx}>Kind</TableCell>
                  <TableCell sx={resourceCellSx}>Target</TableCell>
                  <TableCell sx={detailCellSx}>Reason</TableCell>
                  <TableCell sx={{ width: { xs: 180, lg: 220 } }}>Suppression</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {suppressedSignals.map((signal) => {
                  const actionableSignal = signalWithHistoryKey(signal);
                  return (
                    <TableRow key={`${signal.historyKey || ""}/${signal.kind}/${signal.namespace || ""}/${signal.name || ""}/${signal.reason}`}>
                      <TableCell sx={statusCellSx}>
                        <Box sx={{ display: "flex", alignItems: "center", gap: 0.5, flexWrap: "nowrap" }}>
                          <StatusChip size="small" color={signalSeverityColor(signal.severity)} label={signal.severity} />
                          <SignalActions token={token} signal={actionableSignal} onInvestigate={setInvestigationSignal} />
                        </Box>
                      </TableCell>
                      <TableCell sx={kindCellSx}>
                        <Chip size="small" variant="outlined" label={signalKindLabel(signal)} title={signal.resourceKind || signal.kind} />
                      </TableCell>
                      <TableCell sx={resourceCellSx}>
                        <TruncatedText title={signalResourceName(signal)} fontWeight={600}>{signalResourceName(signal)}</TruncatedText>
                        <TruncatedText title={signalLocation(signal)} variant="caption" color="text.secondary">{signalLocation(signal)}</TruncatedText>
                      </TableCell>
                      <TableCell sx={detailCellSx}>
                        <Typography variant="body2" sx={{ fontWeight: 600, overflowWrap: "anywhere" }}>{signal.reason}</Typography>
                      </TableCell>
                      <TableCell sx={{ width: { xs: 180, lg: 220 } }}>
                        <Typography variant="body2">{suppressionModeLabel(signal)}</Typography>
                        {suppressionExpiryLabel(signal) ? (
                          <Typography variant="caption" color="text.secondary" sx={{ display: "block" }}>
                            Expires {suppressionExpiryLabel(signal)}
                          </Typography>
                        ) : null}
                        {signal.suppression?.comment?.trim() ? (
                          <Typography variant="caption" color="text.secondary" sx={{ display: "block", overflowWrap: "anywhere" }}>
                            Comment: {signal.suppression.comment.trim()}
                          </Typography>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </TableContainer>
        </Box>
      ) : null}
      <SignalInvestigationDialog
        token={token}
        signal={investigationSignal}
        onClose={() => setInvestigationSignal(null)}
      />
    </Paper>
  );
}
