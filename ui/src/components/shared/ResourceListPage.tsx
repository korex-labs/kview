import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Box,
  Chip,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Paper,
  TextField,
  Typography,
} from "@mui/material";
import {
  DataGrid,
  GridColDef,
  GridColumnVisibilityModel,
  GridRowId,
  GridRowSelectionModel,
  GridSortModel,
  gridPaginatedVisibleSortedGridRowIdsSelector,
  gridVisibleColumnDefinitionsSelector,
  useGridApiRef,
  useGridApiContext,
  useGridSelector,
} from "@mui/x-data-grid";
import useListQuery, { type ListFetchReason, type LiveProjectionPoll } from "../../utils/useListQuery";
import { defaultRevisionPollSec } from "../../utils/dataplaneRevisionPoll";
import useEmptyListAccessCheck from "../../utils/useEmptyListAccessCheck";
import useListFilters from "../../utils/useListFilters";
import { getResourceIcon, getResourceLabel, getResourceViewPolicy, listResourceAccess, type AccessReviewResource } from "../../utils/k8sResources";
import type { ListResourceKey } from "../../utils/k8sResources";
import type { DataplaneListMeta, ResourceListFetchResult } from "../../types/api";
import ListStateOverlay from "./ListStateOverlay";
import BulkActionsDialog, { bulkActionsFor, type BulkTarget } from "../mutations/BulkActionsDialog";
import ResourceTableToolbar, { type ResourceTableToolbarProps } from "./ResourceTableToolbar";
import DataplaneListMetaStrip from "./DataplaneListMetaStrip";
import { useActiveContext } from "../../activeContext";
import { useConnectionState } from "../../connectionState";
import { useKeyboardControls, useTableKeyboardControls } from "../../keyboard/KeyboardProvider";
import { eventToBinding } from "../../keyboard/keyboardUtils";
import { tableNavigationDirectionForBinding, type TableNavigationDirection } from "../../keyboard/shortcuts";
import { useUserSettings } from "../../settingsContext";
import ResourceIcon from "../icons/resources/ResourceIcon";
import { recordListSnapshot } from "../../utils/performanceDiagnostics";
import {
  buildResourceTagsIndex,
  cleanupResourceTagAssignmentsForScope,
  resourceTagFilterMatches,
  type ResourceTagTarget,
} from "../../resourceTags";
import { ResourceTagsCell } from "./ResourceTags";
import type { SavedResourceViewDefinition } from "../../settings";
import {
  clearPendingSavedResourceView,
  defaultSavedResourceViewName,
  dispatchApplySavedResourceView,
  loadPendingSavedResourceView,
  recordsEqual,
  savedResourceViewsEnabled,
  savedSortModelFromGrid,
  savedViewMatchesCurrentState,
  savedViewMatchesLocation,
  sortModelsEqual,
} from "../../savedViews";
import {
  clearPendingFocusedResourceView,
  loadPendingFocusedResourceView,
} from "../../focusedResourceViews";
import {
  getResourceMemoryRecord,
  loadResourceMemoryStore,
  RESOURCE_MEMORY_CHANGED_EVENT,
  resourceMemoryStatusLabel,
  type ResourceMemoryStatus,
  type ResourceMemoryTarget,
} from "../../resourceMemory";
import { DialogActionButton } from "./AppActions";

const bulkLimit = 50;

function BulkPageCheckbox({ eligible, selected, toggle }: {
  eligible: Map<string, BulkTarget>; selected: Map<string, BulkTarget>; toggle: (ids: string[]) => void;
}) {
  const api = useGridApiContext();
  const page = useGridSelector(api, gridPaginatedVisibleSortedGridRowIdsSelector);
  const ids = page.map(String).filter(id => eligible.has(id));
  const count = ids.filter(id => selected.has(id)).length;
  const all = ids.length > 0 && count === ids.length;
  const overLimit = !all && selected.size + ids.length - count > bulkLimit;
  return <Checkbox size="small" title={overLimit ? "Selecting this page would exceed the 50-resource limit" : undefined} checked={all} indeterminate={count > 0 && !all}
    disabled={!ids.length || overLimit}
    slotProps={{ input: { "aria-label": "Select eligible rows on this page" } }}
    onChange={() => toggle(ids)} />;
}

const defaultDataplaneRefreshSec = 0;
const columnWidthsStoragePrefix = "kview:list:columnWidths:v1";

export function columnWidthsStorageKey(contextName: string, resourceKey: string, namespace: string | null | undefined): string {
  return [
    columnWidthsStoragePrefix,
    encodeURIComponent(contextName || "default"),
    encodeURIComponent(resourceKey),
    encodeURIComponent(namespace || ""),
  ].join(":");
}

export function loadPersistedColumnWidths(key: string): Record<string, number> {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [field, width] of Object.entries(parsed)) {
      if (typeof field !== "string" || !field) continue;
      if (typeof width !== "number" || !Number.isFinite(width)) continue;
      const normalized = Math.round(width);
      if (normalized >= 40 && normalized <= 2000) out[field] = normalized;
    }
    return out;
  } catch {
    return {};
  }
}

export function savePersistedColumnWidths(key: string, widths: Record<string, number>) {
  try {
    const cleaned: Record<string, number> = {};
    for (const [field, width] of Object.entries(widths)) {
      if (!field || typeof width !== "number" || !Number.isFinite(width)) continue;
      const normalized = Math.round(width);
      if (normalized >= 40 && normalized <= 2000) cleaned[field] = normalized;
    }
    if (Object.keys(cleaned).length === 0) {
      window.localStorage.removeItem(key);
      return;
    }
    window.localStorage.setItem(key, JSON.stringify(cleaned));
  } catch {
    // Ignore storage failures; column resizing should remain non-blocking.
  }
}

export function shouldCleanupResourceTagAssignments(resourceKey: ListResourceKey, dataplaneMeta: DataplaneListMeta | null): boolean {
  if (resourceKey === "namespaces") return false;
  return (
    (dataplaneMeta?.state === "ok" || dataplaneMeta?.state === "empty") &&
    dataplaneMeta?.freshness === "hot" &&
    dataplaneMeta?.coverage === "full" &&
    dataplaneMeta?.completeness === "complete"
  );
}

function escapeAttributeValue(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(value);
  return value.replace(/["\\]/g, "\\$&");
}

const tableNavigationDeltas: Record<TableNavigationDirection, { rowDelta: number; colDelta: number }> = {
  up: { rowDelta: -1, colDelta: 0 },
  down: { rowDelta: 1, colDelta: 0 },
  left: { rowDelta: 0, colDelta: -1 },
  right: { rowDelta: 0, colDelta: 1 },
};
const emptyRowSelectionModel: GridRowSelectionModel = { type: "include", ids: new Set() };

function singleRowSelectionModel(id: GridRowId): GridRowSelectionModel {
  return { type: "include", ids: new Set([id]) };
}

function selectedRowId(selectionModel: GridRowSelectionModel): string | null {
  const first = selectionModel.ids.values().next();
  return first.done ? null : String(first.value);
}

function newSavedViewId(): string {
  return `saved-view-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function visibilityModelsEqual(a: GridColumnVisibilityModel, b: GridColumnVisibilityModel): boolean {
  return recordsEqual(a as Record<string, boolean>, b as Record<string, boolean>);
}

function valueMatchesQuery(value: unknown, query: string): boolean {
  if (value == null) return false;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value).toLowerCase().includes(query);
  }
  if (Array.isArray(value)) {
    return value.some((item) => valueMatchesQuery(item, query));
  }
  return false;
}

function rowFieldValue(row: unknown, field: string): unknown {
  if (!field || !row || typeof row !== "object") return undefined;
  let current: unknown = row;
  for (const segment of field.split(".")) {
    if (!segment || current == null) return undefined;
    if (Array.isArray(current)) {
      current = current
        .map((item) => item && typeof item === "object" ? (item as Record<string, unknown>)[segment] : undefined)
        .filter((value) => value != null);
      continue;
    }
    if (typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

export function resourceListRowMatchesSearchFields(row: unknown, fields: string[], query: string): boolean {
  return fields.some((field) => valueMatchesQuery(rowFieldValue(row, field), query));
}

export function resourceMemoryTargetForListRow<TRow extends { id: string }>(
  row: TRow,
  contextName: string,
  resourceKey: ListResourceKey,
  namespace?: string | null,
): ResourceMemoryTarget | null {
  const shaped = row as TRow & {
    id?: unknown;
    name?: unknown;
    chartName?: unknown;
    namespace?: unknown;
  };
  const name = typeof shaped.name === "string" && shaped.name
    ? shaped.name
    : typeof shaped.chartName === "string" && shaped.chartName
      ? shaped.chartName
      : typeof shaped.id === "string" && shaped.id
        ? shaped.id
        : "";
  if (!contextName || !name) return null;
  const rowNamespace = typeof shaped.namespace === "string" ? shaped.namespace : namespace;
  return {
    context: contextName,
    resource: resourceKey,
    namespace: rowNamespace || "",
    name,
  };
}

function resourceMemoryListStatusColor(status: ResourceMemoryStatus): "default" | "info" | "warning" | "error" | "success" {
  switch (status) {
    case "watch":
      return "info";
    case "do-not-touch":
      return "error";
    case "investigating":
      return "warning";
    case "resolved":
      return "success";
    default:
      return "default";
  }
}

function rowIdentityValue(row: unknown, fields: string[]): string {
  return fields
    .map((field) => rowFieldValue(row, field))
    .filter((value): value is string | number | boolean => (
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean"
    ))
    .map(String)
    .filter(Boolean)
    .join(" ");
}

export type ResourceListPageDrawerProps<TRow extends { id: string } = { id: string }> = {
  selectedId: string | null;
  /** The row object when a row is selected (for drawers that need the full row, e.g. HelmChart). */
  selectedRow: TRow | null;
  open: boolean;
  onClose: () => void;
  refetch: () => Promise<void>;
};

export type ResourceListPageProps<TRow extends { id: string }> = {
  token: string;
  /** Exact resource identities must not share aggregate column preferences. */
  columnPreferencesKey?: string;
  getBulkTarget?: (row: TRow) => BulkTarget;
  isRowActionable?: (row: TRow) => boolean;
  disableResourceNotes?: boolean;
  title?: React.ReactNode;
  columns: GridColDef<TRow>[];
  getResourceTagTarget?: (row: TRow, contextName: string) => ResourceTagTarget | null;
  /** Return rows plus optional dataplane list metadata for the shared meta strip. */
  fetchRows: (contextName?: string, reason?: ListFetchReason, signal?: AbortSignal) => Promise<ResourceListFetchResult<TRow>>;
  /** Optional line above list quality strip (e.g. namespace row status). */
  dataplaneMetaPrefix?: React.ReactNode;
  /** Optional compact control in the metadata chip row. */
  dataplaneMetaControl?: React.ReactNode;
  /** Hide manual refresh controls while a resource owns its update stream. */
  hideRefresh?: boolean;
  /** Optional merge of fetched rows (e.g. progressive namespace enrichment). */
  mapRows?: (rows: TRow[]) => TRow[];
  mapRowsDeps?: unknown[];
  enabled?: boolean;
  filterPredicate?: (row: TRow, query: string) => boolean;
  filterLabel?: string;
  filterIntent?: { value: string; nonce: number } | null;
  onFilterIntentApplied?: (nonce: number) => void;
  resourceLabel?: string;
  resourceKey: ListResourceKey;
  accessResource?: AccessReviewResource;
  namespace?: string | null;
  defaultSortField?: string;
  initialColumnVisibilityModel?: GridColumnVisibilityModel;
  /**
   * Initial toolbar refresh interval in seconds. Default 0 (Off): lists rely on dataplane-backed
   * snapshots and one-shot load; periodic polling can hit proxy/API limits. Users can enable
   * 3s–60s from the toolbar when needed.
   */
  initialRefreshSec?: number;
  renderDrawer: (props: ResourceListPageDrawerProps<TRow>) => React.ReactNode;
  /** Optional extra content in the footer row (e.g. Helm Install button). Receives refetch for post-action refresh. */
  renderFooterExtra?: (refetch: () => Promise<void>) => React.ReactNode;
  /** Optional row height for DataGrid (e.g. () => "auto" for multi-line cells). */
  getRowHeight?: () => "auto" | number;
  /** Disable the secondary SAR overlay for routes that intentionally serve sparse derived fallbacks. */
  skipEmptyAccessCheck?: boolean;
  /**
   * Dataplane-backed lists: poll GET /api/dataplane/revision cheaply; full fetchRows only when revision changes.
   * Ignored when the user selects a full list refresh interval (`refreshSec > 0`) in the toolbar.
   */
  dataplaneRevisionPoll?: {
    fetchRevision: (contextName?: string) => Promise<string>;
    pollSec?: number;
  };
  /** Full dataplane-backed refetch cadence while toolbar refresh remains Off. Default 0: revision changes drive refetches. */
  dataplaneRefreshSec?: number;
  liveProjectionPoll?: LiveProjectionPoll<TRow>;
  externalRevision?: string;
  suspendPolling?: boolean;
  onSnapshotRevision?: (revision?: string) => void;
  getRowInstance?: (row: TRow) => string | undefined;
};

/**
 * Reusable resource list page: DataGrid with toolbar, no-rows overlay, footer, and drawer slot.
 * Resource-specific: columns, fetchRows, optional filterPredicate, and drawer are passed in.
 */
export default function ResourceListPage<TRow extends { id: string }>({
  token,
  columnPreferencesKey,
  isRowActionable,
  getBulkTarget,
  disableResourceNotes = false,
  title,
  columns,
  getResourceTagTarget,
  fetchRows,
  enabled = true,
  filterPredicate,
  filterLabel,
  filterIntent,
  onFilterIntentApplied,
  resourceLabel,
  resourceKey,
  accessResource,
  namespace = null,
  defaultSortField,
  initialColumnVisibilityModel,
  initialRefreshSec,
  dataplaneMetaPrefix,
  dataplaneMetaControl,
  hideRefresh = false,
  mapRows,
  mapRowsDeps,
  renderDrawer,
  renderFooterExtra,
  getRowHeight,
  skipEmptyAccessCheck = false,
  dataplaneRevisionPoll,
  dataplaneRefreshSec,
  liveProjectionPoll,
  externalRevision,
  suspendPolling,
  onSnapshotRevision,
  getRowInstance,
}: ResourceListPageProps<TRow>) {
  const { settings, setSettings } = useUserSettings();
  const resourceTagsIndex = useMemo(() => buildResourceTagsIndex(settings.resourceTags), [settings.resourceTags]);
  const activeContext = useActiveContext();
  const [resourceMemoryStore, setResourceMemoryStore] = useState(() => loadResourceMemoryStore());
  const { health } = useConnectionState();
  const { keyboardSettings, requestKeyboardFocus } = useKeyboardControls();
  const offline = health === "unhealthy";
  const diagnosticsLabel = `${resourceKey}${namespace ? `/${namespace}` : ""}`;
  const effectiveResourceLabel = resourceLabel || getResourceLabel(resourceKey);
  const effectiveTitle = title ?? (namespace ? <>{effectiveResourceLabel} — {namespace}</> : effectiveResourceLabel);
  const effectiveAccessResource = accessResource || listResourceAccess[resourceKey];

  useEffect(() => {
    const refreshResourceMemory = () => setResourceMemoryStore(loadResourceMemoryStore());
    window.addEventListener(RESOURCE_MEMORY_CHANGED_EVENT, refreshResourceMemory);
    window.addEventListener("storage", refreshResourceMemory);
    return () => {
      window.removeEventListener(RESOURCE_MEMORY_CHANGED_EVENT, refreshResourceMemory);
      window.removeEventListener("storage", refreshResourceMemory);
    };
  }, []);

  const resourceTagTargetForRow = useCallback((row: TRow, contextName: string): ResourceTagTarget | null => {
    if (getResourceTagTarget) return getResourceTagTarget(row, contextName);
    const shaped = row as TRow & {
      id?: unknown;
      name?: unknown;
      chartName?: unknown;
      namespace?: unknown;
      labels?: unknown;
      annotations?: unknown;
    };
    const name = typeof shaped.name === "string" && shaped.name
      ? shaped.name
      : typeof shaped.chartName === "string" && shaped.chartName
        ? shaped.chartName
        : typeof shaped.id === "string" && shaped.id
          ? shaped.id
          : "";
    if (!name) return null;
    const rowNamespace = typeof shaped.namespace === "string" ? shaped.namespace : namespace;
    return {
      context: contextName,
      resource: resourceKey,
      namespace: rowNamespace || "",
      name,
      labels: shaped.labels && typeof shaped.labels === "object" && !Array.isArray(shaped.labels)
        ? shaped.labels as Record<string, string>
        : undefined,
      annotations: shaped.annotations && typeof shaped.annotations === "object" && !Array.isArray(shaped.annotations)
        ? shaped.annotations as Record<string, string>
        : undefined,
    };
  }, [getResourceTagTarget, namespace, resourceKey]);

  const columnsWithTags = useMemo(() => {
    if (!settings.resourceTags.enabled) return columns;
    if (columns.some((col) => col.field === "resourceTags")) return columns;
    const tagColumn: GridColDef<TRow> = {
      field: "resourceTags",
      headerName: "Tags",
      width: 320,
      minWidth: 220,
      sortable: false,
      filterable: false,
      renderCell: (p) => {
        const target = resourceTagTargetForRow(p.row, activeContext);
        return target ? <ResourceTagsCell target={target} /> : null;
      },
    };
    const nameIndex = columns.findIndex((col) => col.field === "name" || col.field === "chartName");
    if (nameIndex < 0) return [tagColumn, ...columns];
    return [...columns.slice(0, nameIndex + 1), tagColumn, ...columns.slice(nameIndex + 1)];
  }, [activeContext, columns, resourceTagTargetForRow, settings.resourceTags.enabled]);

  const columnsWithResourceNotes = useMemo(() => {
    if (disableResourceNotes || columnsWithTags.some((col) => col.field === "resourceNotes")) return columnsWithTags;
    const notesColumn: GridColDef<TRow> = {
      field: "resourceNotes",
      headerName: "Notes",
      width: 150,
      minWidth: 120,
      sortable: false,
      filterable: false,
      renderCell: (p) => {
        const target = resourceMemoryTargetForListRow(p.row, activeContext, resourceKey, namespace);
        const record = target ? getResourceMemoryRecord(resourceMemoryStore, target) : null;
        return record ? (
          <Chip
            size="small"
            variant="outlined"
            color={resourceMemoryListStatusColor(record.status)}
            label={resourceMemoryStatusLabel(record.status)}
            title="Local operator notes saved"
          />
        ) : null;
      },
    };
    const nameIndex = columnsWithTags.findIndex((col) => col.field === "name" || col.field === "chartName");
    const tagIndex = columnsWithTags.findIndex((col) => col.field === "resourceTags");
    const insertAfter = tagIndex >= 0 ? tagIndex : nameIndex;
    if (insertAfter < 0) return [notesColumn, ...columnsWithTags];
    return [...columnsWithTags.slice(0, insertAfter + 1), notesColumn, ...columnsWithTags.slice(insertAfter + 1)];
  }, [activeContext, columnsWithTags, disableResourceNotes, namespace, resourceKey, resourceMemoryStore]);

  const orderedColumns = useMemo(() => {
    if (!columnsWithResourceNotes.some((col) => col.field === "listSignalSeverity")) return columnsWithResourceNotes;
    const fieldPriority = (field: string): number => {
      const f = field.toLowerCase();
      if (f === "isfavourite") return 0;
      if (f === "name") return 1;
      if (f === "resourcetags" || f === "resourcenotes") return 2;
      if (f === "listsignalseverity") return 2;
      if (f === "liststatus" || f === "status" || f === "phase" || f === "health") return 3;
      if (f.includes("age")) return 6;
      if (f.includes("time") || f.includes("last") || f.includes("seen") || f.includes("updated")) return 5;
      return 4;
    };
    return [...columnsWithResourceNotes].sort((a, b) => {
      const pa = fieldPriority(String(a.field));
      const pb = fieldPriority(String(b.field));
      if (pa !== pb) return pa - pb;
      return 0;
    });
  }, [columnsWithResourceNotes]);
  const columnWidthsKey = useMemo(
    () => columnWidthsStorageKey(activeContext, columnPreferencesKey || resourceKey, namespace),
    [activeContext, columnPreferencesKey, namespace, resourceKey],
  );
  const [columnWidths, setColumnWidths] = useState<Record<string, number>>(() => loadPersistedColumnWidths(columnWidthsKey));
  const resourceViewPolicy = getResourceViewPolicy(resourceKey);
  const effectiveFilterLabel = filterLabel || resourceViewPolicy.filterLabel;
  const getViewQuickFilterKey = useCallback(
    (row: TRow) => rowIdentityValue(row, resourceViewPolicy.identity),
    [resourceViewPolicy.identity],
  );
  const effectiveFilterPredicate = useCallback(
    (row: TRow, q: string) => (filterPredicate?.(row, q) ?? false) || resourceListRowMatchesSearchFields(row, resourceViewPolicy.searchFields, q),
    [filterPredicate, resourceViewPolicy.searchFields],
  );
  const defaultSortModel = useMemo<GridSortModel>(
    () => [{
      field: defaultSortField || resourceViewPolicy.defaultSort.field || "name",
      sort: defaultSortField ? "asc" : resourceViewPolicy.defaultSort.direction,
    }],
    [defaultSortField, resourceViewPolicy.defaultSort.direction, resourceViewPolicy.defaultSort.field],
  );
  const [sortModel, setSortModel] = useState<GridSortModel>(defaultSortModel);
  const defaultColumnVisibilityModelKey = useMemo(
    () => JSON.stringify(initialColumnVisibilityModel || {}),
    [initialColumnVisibilityModel],
  );
  const defaultColumnVisibilityModel = useMemo<GridColumnVisibilityModel>(() => {
    const defaults = JSON.parse(defaultColumnVisibilityModelKey) as GridColumnVisibilityModel;
    if (!columnPreferencesKey) return defaults;
    try {
      const stored: unknown = JSON.parse(window.localStorage.getItem(`${columnWidthsKey}:visibility`) || "null");
      if (stored && typeof stored === "object" && !Array.isArray(stored)) {
        return { ...defaults, ...Object.fromEntries(Object.entries(stored).filter(([, value]) => typeof value === "boolean")) };
      }
    } catch { /* Preferences are optional when browser storage is unavailable. */ }
    return defaults;
  }, [columnPreferencesKey, columnWidthsKey, defaultColumnVisibilityModelKey]);
  const [columnVisibilityModel, setColumnVisibilityModel] = useState<GridColumnVisibilityModel>(defaultColumnVisibilityModel);
  useEffect(() => {
    setColumnWidths((prev) => {
      const next = loadPersistedColumnWidths(columnWidthsKey);
      return recordsEqual(prev, next) ? prev : next;
    });
  }, [columnWidthsKey]);
  useEffect(() => {
    setSortModel((prev) => sortModelsEqual(prev, defaultSortModel) ? prev : defaultSortModel);
  }, [defaultSortModel]);
  useEffect(() => {
    setColumnVisibilityModel((prev) => visibilityModelsEqual(prev, defaultColumnVisibilityModel) ? prev : defaultColumnVisibilityModel);
  }, [defaultColumnVisibilityModel]);
  const gridColumns = useMemo(
    () => orderedColumns.map((col) => {
      const width = columnWidths[String(col.field)];
      if (!width) return col;
      return {
        ...col,
        flex: undefined,
        width,
      };
    }),
    [columnWidths, orderedColumns],
  );

  const [selectionModel, setSelectionModel] = useState<GridRowSelectionModel>(emptyRowSelectionModel);
  const selectedId = useMemo<string | null>(() => {
    return selectedRowId(selectionModel);
  }, [selectionModel]);

  const [drawerOpen, setDrawerOpen] = useState(false);
  /** Id of the row shown in the drawer (set when opening via Open or double-click). */
  const [drawerSelectedId, setDrawerSelectedId] = useState<string | null>(null);
  const filterInputRef = useRef<HTMLInputElement | null>(null);
  const keepFilterFocusRef = useRef(false);
  const apiRef = useGridApiRef();
  const [refreshSec, setRefreshSec] = useState<number>(initialRefreshSec ?? 0);
  const [saveViewDialogOpen, setSaveViewDialogOpen] = useState(false);
  const [saveViewName, setSaveViewName] = useState("");
  const [saveViewExistingId, setSaveViewExistingId] = useState<string | null>(null);
  const [deleteViewId, setDeleteViewId] = useState<string | null>(null);
  const [activeSavedViewId, setActiveSavedViewId] = useState("");

  useEffect(() => {
    setRefreshSec(initialRefreshSec ?? 0);
  }, [initialRefreshSec]);

  const fetchRowsStable = useCallback((reason: ListFetchReason, signal?: AbortSignal) => {
    // A refresh updates rows in place; only a new list load resets selection.
    if (reason === "initial") setSelectionModel(emptyRowSelectionModel);
    return fetchRows(activeContext, reason, signal);
  }, [activeContext, fetchRows]);
  const fetchRevisionStable = useCallback(
    () => dataplaneRevisionPoll?.fetchRevision(activeContext) ?? Promise.resolve("0"),
    [activeContext, dataplaneRevisionPoll],
  );

  const { items: rows, dataplaneMeta, error, loading, lastRefresh, refetch } = useListQuery<TRow>({
    enabled,
    externalRevision,
    suspendPolling,
    liveProjectionPoll,
    abortWhenHidden: suspendPolling,
    queryKey: [token, activeContext, namespace ?? "", effectiveResourceLabel, fetchRows],
    refreshSec,
    fetchItems: fetchRowsStable,
    mapRows,
    mapRowsDeps,
    fetchRevision: dataplaneRevisionPoll ? fetchRevisionStable : undefined,
    revisionPollSec: dataplaneRevisionPoll ? (dataplaneRevisionPoll.pollSec ?? defaultRevisionPollSec) : 0,
    dataplaneRefreshSec: dataplaneRevisionPoll
      ? (dataplaneRefreshSec ?? defaultDataplaneRefreshSec)
      : 0,
    diagnosticsLabel,
  });

  useEffect(() => { onSnapshotRevision?.(dataplaneMeta?.revision); }, [dataplaneMeta, onSnapshotRevision]);
  const instancesRef = useRef(new Map<string, string | undefined>());
  const instanceRowsRef = useRef<TRow[] | null>(null);
  useEffect(() => {
    if (!getRowInstance || instanceRowsRef.current === rows) return;
    instanceRowsRef.current = rows;
    const previous = instancesRef.current;
    const current = new Map(rows.map((row) => [row.id, getRowInstance(row)]));
    // Disappearance invalidates the old instance immediately, not just when a
    // different UID arrives in the very next snapshot.
    // Without a UID we cannot prove continuity across snapshots. Do not invent
    // instance identity from a reusable namespace/name or a moving age value.
    const invalidated = new Set([...previous.keys()].filter((id) => !current.has(id) || !previous.get(id) || !current.get(id) || previous.get(id) !== current.get(id)));
    if (invalidated.size) {
      setSelectionModel((old) => ({ ...old, ids: new Set([...old.ids].filter((id) => !invalidated.has(String(id)))) }));
      if (drawerSelectedId && invalidated.has(drawerSelectedId)) {
        setDrawerOpen(false);
        setDrawerSelectedId(null);
      }
    }
    instancesRef.current = current;
  }, [rows, getRowInstance, drawerSelectedId]);

  const accessDenied = useEmptyListAccessCheck({
    token,
    itemsLength: rows.length,
    error,
    loading: loading || skipEmptyAccessCheck,
    resource: effectiveAccessResource,
    namespace,
    contextName: activeContext,
  });

  const smartFilterContext = useMemo(
    () => ({
      contextName: activeContext,
      namespace,
      resourceKey,
    }),
    [activeContext, namespace, resourceKey],
  );

  const { filter, setFilter, selectedQuickFilter, toggleQuickFilter, quickFilters, filteredRows } =
    useListFilters<TRow>({
      rows,
      lastRefresh,
      getQuickFilterKey: getViewQuickFilterKey,
      getResourceTagTarget: (row) => resourceTagTargetForRow(row, activeContext),
      filterPredicate: (row, q) => {
        if (effectiveFilterPredicate(row, q)) return true;
        const target = resourceTagTargetForRow(row, activeContext);
        return target ? resourceTagFilterMatches(settings.resourceTags, resourceTagsIndex, target, q) : false;
      },
      smartFilterContext,
      diagnosticsLabel,
    });

  const bulkAvailable = Boolean(getBulkTarget && activeContext && token && enabled && !offline && bulkActionsFor(resourceKey).length);
  const bulkScope = JSON.stringify([token, activeContext, resourceKey, namespace, filter]);
  const [bulk, setBulk] = useState<{ scope: string; selected: Map<string, BulkTarget>; reviewing: string | null; submitted?: boolean } | null>(null);
  const selecting = bulk !== null;
  const eligible = useMemo(() => {
    const targets = new Map<string, BulkTarget>();
    if (!selecting || !getBulkTarget) return targets;
    for (const row of filteredRows) {
      const target = getBulkTarget(row);
      if (target.uid && target.uid.trim() === target.uid && target.name && (namespace ? target.namespace === namespace : !target.namespace)
        && (!isRowActionable || isRowActionable(row))) targets.set(row.id, target);
    }
    return targets;
  }, [selecting, filteredRows, getBulkTarget, namespace, isRowActionable]);
  // Invalidate the whole operation rather than silently shrinking or retargeting a batch.
  const bulkActive = !!bulk && bulkAvailable && bulk.scope === bulkScope && (bulk.submitted || [...bulk.selected].every(([id, pinned]) => {
    const current = eligible.get(id);
    return !!current && current.uid === pinned.uid && current.name === pinned.name && current.namespace === pinned.namespace;
  }));
  useEffect(() => { if (!bulkActive) setBulk(null); }, [bulkActive]);
  const pinnedTargets = useMemo(() => Array.from(bulk?.selected.values() ?? []), [bulk?.selected]);
  const toggleBulkRows = (ids: string[]) => setBulk(prev => {
    if (!prev || !bulkActive || prev.reviewing) return prev;
    const selected = new Map(prev.selected);
    if (ids.every(id => selected.has(id))) ids.forEach(id => selected.delete(id));
    else for (const id of ids) {
      const target = eligible.get(id);
      if (!target) return prev;
      selected.set(id, target);
    }
    return selected.size <= bulkLimit ? { ...prev, selected } : prev;
  });
  const bulkColumn: GridColDef<TRow> = {
    field: "__bulk", headerName: "Select", width: 58, sortable: false, filterable: false, hideable: false,
    disableColumnMenu: true, resizable: false,
    renderHeader: () => bulk && <BulkPageCheckbox eligible={eligible} selected={bulk.selected} toggle={toggleBulkRows} />,
    renderCell: ({ row, tabIndex }) => <Checkbox size="small" tabIndex={tabIndex} checked={!!bulk?.selected.has(row.id)}
      disabled={!eligible.has(row.id) || (bulk?.selected.size === bulkLimit && !bulk.selected.has(row.id))}
      slotProps={{ input: { "aria-label": `Select ${row.id}` } }}
      onKeyDown={event => { if (event.key === " ") event.stopPropagation(); }}
      onClick={event => event.stopPropagation()} onChange={() => toggleBulkRows([row.id])} />,
  };

  useEffect(() => {
    if (!filterIntent) return;
    setFilter(filterIntent.value);
    onFilterIntentApplied?.(filterIntent.nonce);
  }, [filterIntent, onFilterIntentApplied, setFilter]);

  useEffect(() => {
    const intent = loadPendingFocusedResourceView();
    if (!intent || intent.resource !== resourceKey) return;
    if (intent.context && intent.context !== activeContext) return;
    if (intent.namespace && intent.namespace !== (namespace || "")) return;
    keepFilterFocusRef.current = false;
    setActiveSavedViewId("");
    clearPendingSavedResourceView();
    setFilter(intent.filter || "");
    clearPendingFocusedResourceView();
  }, [activeContext, namespace, resourceKey, setFilter]);

  useEffect(() => {
    if (!settings.resourceTags.enabled || loading || error) return;
    const targets = rows
      .map((row) => resourceTagTargetForRow(row, activeContext))
      .filter((target): target is ResourceTagTarget => Boolean(target));
    if (targets.length === 0) return;
    if (!shouldCleanupResourceTagAssignments(resourceKey, dataplaneMeta)) return;
    setSettings((prev) => ({
      ...prev,
      resourceTags: cleanupResourceTagAssignmentsForScope(prev.resourceTags, targets, true),
    }));
  }, [activeContext, dataplaneMeta, error, loading, resourceKey, resourceTagTargetForRow, rows, setSettings, settings.resourceTags.enabled]);

  useEffect(() => {
    recordListSnapshot({
      label: diagnosticsLabel,
      rows: rows.length,
      filteredRows: filteredRows.length,
      quickFilters: quickFilters.length,
    });
  }, [diagnosticsLabel, filteredRows.length, quickFilters.length, rows.length]);

  const handleRowDoubleClick = useCallback((row: TRow) => {
    if (bulkActive || (isRowActionable && !isRowActionable(row))) return;
    keepFilterFocusRef.current = false;
    setSelectionModel(singleRowSelectionModel(row.id));
    setDrawerSelectedId(row.id);
    setDrawerOpen(true);
  }, [bulkActive, isRowActionable]);

  const handleOpenRowId = useCallback((rowId: string) => {
    const row = rows.find((item) => item.id === rowId);
    if (bulkActive || !row || (isRowActionable && !isRowActionable(row))) return false;
    keepFilterFocusRef.current = false;
    setSelectionModel(singleRowSelectionModel(rowId));
    setDrawerSelectedId(rowId);
    setDrawerOpen(true);
    return true;
  }, [bulkActive, isRowActionable, rows]);

  const focusGridCell = useCallback((rowId: string, field: string) => {
    if (!rowId || !field) return false;
    const target = rows.find((row) => row.id === rowId);
    if (!bulkActive && (!isRowActionable || (target && isRowActionable(target)))) {
      setSelectionModel(singleRowSelectionModel(rowId));
    }
    apiRef.current?.setCellFocus(rowId, field);
    const focusCell = () => {
      const root = apiRef.current?.rootElementRef?.current;
      const row = Array.from(root?.querySelectorAll<HTMLElement>('[role="row"][data-id]') || [])
        .find((el) => el.getAttribute("data-id") === rowId);
      const cell = row?.querySelector<HTMLElement>(`[role="gridcell"][data-field="${escapeAttributeValue(field)}"]`);
      cell?.focus();
      return !!cell;
    };
    requestKeyboardFocus({ id: "resource-table.cell", focus: focusCell });
    return true;
  }, [apiRef, bulkActive, isRowActionable, requestKeyboardFocus, rows]);

  const handleOpenSelectedRow = useCallback(() => {
    const focusedId = apiRef.current?.state?.focus?.cell?.id;
    const targetId = focusedId != null ? String(focusedId) : (selectedId || "");
    return handleOpenRowId(targetId);
  }, [apiRef, handleOpenRowId, selectedId]);

  const handleFocusGrid = useCallback((preferredId?: string | null) => {
    keepFilterFocusRef.current = false;
    const field = gridColumns[0]?.field;
    if (!field) return false;
    const rowIds = apiRef.current?.getAllRowIds?.() || [];
    const focusedId = apiRef.current?.state?.focus?.cell?.id;
    const targetId = preferredId || (focusedId != null ? String(focusedId) : "") || selectedId || String(rowIds[0] ?? filteredRows[0]?.id ?? "");
    return focusGridCell(targetId, field);
  }, [apiRef, filteredRows, focusGridCell, gridColumns, selectedId]);

  const handleMoveGridFocus = useCallback((binding: string, rowId: string, field: string) => {
    const direction = tableNavigationDirectionForBinding(keyboardSettings, binding);
    if (!direction) return false;
    const move = tableNavigationDeltas[direction];
    const rowIds = gridPaginatedVisibleSortedGridRowIdsSelector(apiRef).map(String);
    const fields = gridVisibleColumnDefinitionsSelector(apiRef).map((column) => String(column.field));
    const rowIndex = rowIds.indexOf(rowId);
    const colIndex = fields.indexOf(field);
    if (rowIndex < 0 || colIndex < 0) return false;
    const nextRowIndex = Math.max(0, Math.min(rowIds.length - 1, rowIndex + move.rowDelta));
    const nextColIndex = Math.max(0, Math.min(fields.length - 1, colIndex + move.colDelta));
    return focusGridCell(rowIds[nextRowIndex], fields[nextColIndex]);
  }, [apiRef, focusGridCell, keyboardSettings]);

  const handleCloseDrawer = useCallback(() => {
    const returnId = drawerSelectedId;
    setDrawerOpen(false);
    setDrawerSelectedId(null);
    requestKeyboardFocus({ id: "resource-table.restore-after-drawer", focus: () => handleFocusGrid(returnId) });
  }, [drawerSelectedId, handleFocusGrid, requestKeyboardFocus]);

  const handlePageBy = useCallback((delta: number) => {
    const pagination = apiRef.current?.state?.pagination;
    if (!pagination?.enabled) return false;
    const page = pagination.paginationModel.page;
    const pageSize = pagination.paginationModel.pageSize;
    const rowCount = pagination.rowCount >= 0 ? pagination.rowCount : filteredRows.length;
    const pageCount = Math.max(1, Math.ceil(rowCount / Math.max(1, pageSize)));
    const nextPage = Math.max(0, Math.min(pageCount - 1, page + delta));
    if (nextPage === page) return false;
    apiRef.current?.setPage(nextPage);
    requestKeyboardFocus({
      id: "resource-table.page",
      focus: () => {
        const rowIds = apiRef.current?.getAllRowIds?.() || [];
        const targetId = String(rowIds[nextPage * pageSize] ?? rowIds[0] ?? "");
        return handleFocusGrid(targetId);
      },
    });
    return true;
  }, [apiRef, filteredRows.length, handleFocusGrid, requestKeyboardFocus]);

  useEffect(() => {
    if (drawerOpen || saveViewDialogOpen || Boolean(deleteViewId)) return;
    if (!keepFilterFocusRef.current) return;
    if (!filterInputRef.current) return;
    if (document.activeElement === filterInputRef.current) return;
    requestKeyboardFocus({
      id: "resource-table.filter",
      focus: () => {
        // A queued retry must not reclaim focus after the operator moves on.
        if (!keepFilterFocusRef.current) return true;
        const active = document.activeElement;
        if (active && active !== document.body && active !== filterInputRef.current) {
          keepFilterFocusRef.current = false;
          return true;
        }
        filterInputRef.current?.focus();
        return document.activeElement === filterInputRef.current;
      },
    });
  }, [deleteViewId, drawerOpen, filter, filteredRows, requestKeyboardFocus, saveViewDialogOpen]);

  const tableKeyboardControls = useMemo(() => ({
    focusFilter: () => {
      filterInputRef.current?.focus();
      filterInputRef.current?.select();
      return !!filterInputRef.current;
    },
    focusGrid: handleFocusGrid,
    pagePrevious: () => handlePageBy(-1),
    pageNext: () => handlePageBy(1),
    openSelectedRow: handleOpenSelectedRow,
  }), [handleFocusGrid, handleOpenSelectedRow, handlePageBy]);
  useTableKeyboardControls(tableKeyboardControls);

  const emptyMessage = `No ${effectiveResourceLabel} found.`;
  const filteredEmptyMessage = `No ${effectiveResourceLabel} match the current filter. Clear or change the filter to see ${rows.length === 1 ? "the existing item" : `the ${rows.length} existing items`}.`;

  const savedViewsEnabled = !columnPreferencesKey && savedResourceViewsEnabled(resourceKey);
  const savedViews = useMemo(
    () => savedViewsEnabled ? [...settings.savedViews].sort((a, b) => a.name.localeCompare(b.name)) : [],
    [savedViewsEnabled, settings.savedViews],
  );
  const handleSortModelChange = useCallback((next: GridSortModel) => {
    setSortModel((prev) => sortModelsEqual(prev, next) ? prev : next);
  }, []);
  const handleColumnVisibilityModelChange = useCallback((next: GridColumnVisibilityModel) => {
    setColumnVisibilityModel((prev) => visibilityModelsEqual(prev, next) ? prev : next);
    if (columnPreferencesKey) {
      try { window.localStorage.setItem(`${columnWidthsKey}:visibility`, JSON.stringify(next)); } catch { /* optional */ }
    }
  }, [columnPreferencesKey, columnWidthsKey]);
  const applySavedViewState = useCallback((view: SavedResourceViewDefinition) => {
    if (!savedViewsEnabled) return false;
    if (!savedViewMatchesLocation(view, {
      context: activeContext,
      namespace: namespace || "",
      resource: resourceKey,
    })) {
      return false;
    }
    setActiveSavedViewId(view.id);
    setFilter(view.filter || "");
    const nextSortModel = Array.isArray(view.sortModel) && view.sortModel.length > 0 ? view.sortModel : defaultSortModel;
    setSortModel((prev) => sortModelsEqual(prev, nextSortModel) ? prev : nextSortModel);
    const nextVisibilityModel = {
      ...defaultColumnVisibilityModel,
      ...view.columnVisibilityModel,
    };
    setColumnVisibilityModel((prev) => visibilityModelsEqual(prev, nextVisibilityModel) ? prev : nextVisibilityModel);
    const nextColumnWidths = view.columnWidths || {};
    setColumnWidths((prev) => recordsEqual(prev, nextColumnWidths) ? prev : nextColumnWidths);
    savePersistedColumnWidths(columnWidthsKey, nextColumnWidths);
    return true;
  }, [activeContext, columnWidthsKey, defaultColumnVisibilityModel, defaultSortModel, namespace, resourceKey, savedViewsEnabled, setFilter]);
  useEffect(() => {
    const pendingView = loadPendingSavedResourceView();
    if (!pendingView) return;
    if (!applySavedViewState(pendingView)) return;
    clearPendingSavedResourceView();
  }, [applySavedViewState]);
  const selectedSavedView = useMemo(() => {
    if (!savedViewsEnabled || !activeSavedViewId) return null;
    const view = settings.savedViews.find((item) => item.id === activeSavedViewId);
    if (!view) return null;
    return savedViewMatchesLocation(view, {
      context: activeContext,
      namespace: namespace || "",
      resource: resourceKey,
    }) ? view : null;
  }, [activeContext, activeSavedViewId, namespace, resourceKey, savedViewsEnabled, settings.savedViews]);
  useEffect(() => {
    if (!activeSavedViewId || selectedSavedView) return;
    setActiveSavedViewId("");
  }, [activeSavedViewId, selectedSavedView]);
  const selectedSavedViewId = selectedSavedView?.id || "";
  const selectedSavedViewDirty = useMemo(() => {
    if (!selectedSavedView) return false;
    return !savedViewMatchesCurrentState(selectedSavedView, {
      context: activeContext,
      namespace: namespace || "",
      resource: resourceKey,
      filter,
      sortModel,
      columnVisibilityModel,
      columnWidths,
    });
  }, [activeContext, columnVisibilityModel, columnWidths, filter, namespace, resourceKey, selectedSavedView, sortModel]);
  const savedViewDefaultFilterName = useMemo(() => {
    const quickFilter = quickFilters.find((item) => item.value === selectedQuickFilter);
    if (!quickFilter) return filter;
    return quickFilter.kind === "tag" ? `tag:${quickFilter.label}` : quickFilter.label;
  }, [filter, quickFilters, selectedQuickFilter]);
  const handleClearSavedView = useCallback(() => {
    keepFilterFocusRef.current = false;
    setActiveSavedViewId("");
    clearPendingSavedResourceView();
    setFilter("");
    setSortModel((prev) => sortModelsEqual(prev, defaultSortModel) ? prev : defaultSortModel);
    setColumnVisibilityModel((prev) => (
      visibilityModelsEqual(prev, defaultColumnVisibilityModel) ? prev : defaultColumnVisibilityModel
    ));
    setColumnWidths((prev) => {
      if (recordsEqual(prev, {})) return prev;
      savePersistedColumnWidths(columnWidthsKey, {});
      return {};
    });
  }, [columnWidthsKey, defaultColumnVisibilityModel, defaultSortModel, setFilter]);
  const handleApplySavedView = useCallback((id: string) => {
    if (!id) {
      handleClearSavedView();
      return;
    }
    const view = settings.savedViews.find((item) => item.id === id);
    if (!view) return;
    dispatchApplySavedResourceView(view);
    if (applySavedViewState(view)) {
      clearPendingSavedResourceView();
    }
  }, [applySavedViewState, handleClearSavedView, settings.savedViews]);
  const handleSaveCurrentView = useCallback(() => {
    if (!savedViewsEnabled) return;
    keepFilterFocusRef.current = false;
    const existing = selectedSavedView;
    const fallbackName = existing?.name || defaultSavedResourceViewName({
      resource: resourceKey,
      resourceLabel: effectiveResourceLabel,
      namespace,
      filter,
      filterLabel: savedViewDefaultFilterName,
    });
    setSaveViewExistingId(existing?.id || null);
    setSaveViewName(fallbackName);
    setSaveViewDialogOpen(true);
  }, [effectiveResourceLabel, filter, namespace, resourceKey, savedViewDefaultFilterName, savedViewsEnabled, selectedSavedView]);
  const handleSaveViewDialogClose = useCallback(() => {
    keepFilterFocusRef.current = false;
    setSaveViewDialogOpen(false);
    setSaveViewExistingId(null);
    setSaveViewName("");
  }, []);
  const handleSaveViewConfirm = useCallback(() => {
    if (!savedViewsEnabled) return;
    const name = saveViewName.trim();
    if (!name) return;
    const now = Date.now();
    const existing = saveViewExistingId
      ? settings.savedViews.find((view) => view.id === saveViewExistingId)
      : null;
    const nextView: SavedResourceViewDefinition = {
      id: existing?.id || newSavedViewId(),
      name,
      context: activeContext,
      namespace: namespace || "",
      resource: resourceKey,
      filter,
      sortModel: savedSortModelFromGrid(sortModel),
      columnVisibilityModel: columnVisibilityModel as Record<string, boolean>,
      columnWidths,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    };
    setActiveSavedViewId(nextView.id);
    setSettings((prev) => ({
      ...prev,
      savedViews: [
        nextView,
        ...prev.savedViews.filter((view) => view.id !== nextView.id),
      ].slice(0, 50),
    }));
    handleSaveViewDialogClose();
  }, [activeContext, columnVisibilityModel, columnWidths, filter, handleSaveViewDialogClose, namespace, resourceKey, saveViewExistingId, saveViewName, savedViewsEnabled, setSettings, settings.savedViews, sortModel]);
  const handleDeleteSavedView = useCallback((id: string) => {
    const view = settings.savedViews.find((item) => item.id === id);
    if (!view) return;
    keepFilterFocusRef.current = false;
    setDeleteViewId(view.id);
  }, [settings.savedViews]);
  const handleDeleteViewDialogClose = useCallback(() => {
    keepFilterFocusRef.current = false;
    setDeleteViewId(null);
  }, []);
  const handleDeleteViewConfirm = useCallback(() => {
    if (!deleteViewId) return;
    setSettings((prev) => ({
      ...prev,
      savedViews: prev.savedViews.filter((item) => item.id !== deleteViewId),
    }));
    setActiveSavedViewId((current) => current === deleteViewId ? "" : current);
    setDeleteViewId(null);
  }, [deleteViewId, setSettings]);
  const deleteView = useMemo(
    () => settings.savedViews.find((view) => view.id === deleteViewId) || null,
    [deleteViewId, settings.savedViews],
  );

  return (
    <Paper sx={{ p: 2 }} data-testid={`resource-list-${resourceKey}`}>
      <Typography variant="h6" sx={{ mb: 0.5, flexShrink: 0, display: "flex", alignItems: "center", gap: 1 }}>
        <ResourceIcon name={getResourceIcon(resourceKey)} size={21} sx={{ color: "primary.main" }} />
        {effectiveTitle}
      </Typography>
      <Box sx={{ flexShrink: 0 }}>
        <DataplaneListMetaStrip
          meta={dataplaneMeta}
          token={token}
          activeContext={activeContext}
          prefix={dataplaneMetaPrefix}
          control={dataplaneMetaControl}
          onRefresh={hideRefresh ? undefined : refetch}
          refreshDisabled={!enabled || offline}
          refreshing={loading}
        />
      </Box>

      <Box
        sx={{
          flex: 1,
          minWidth: 0,
          minHeight: 0,
          width: "100%",
          display: "flex",
          flexDirection: "column",
        }}
      >
        <DataGrid<TRow>
          rows={filteredRows}
          columns={bulkActive ? [bulkColumn, ...gridColumns] : gridColumns}
          apiRef={apiRef}
          density="compact"
          // MUI v9 paints native bars on these separate axis owners, not the virtual scroller.
          classes={{ scrollbar: "kview-native-scrollbar" }}
          loading={loading && rows.length === 0}
          sx={{ flex: 1, minHeight: 0, width: "100%" }}
          rowSelection={!bulkActive}
          disableMultipleRowSelection
          isRowSelectable={isRowActionable ? (params) => isRowActionable(params.row) : undefined}
          hideFooterSelectedRowCount
          showToolbar
          rowSelectionModel={selectionModel}
          onRowSelectionModelChange={(m) => setSelectionModel(m)}
          sortModel={sortModel}
          onSortModelChange={handleSortModelChange}
          columnVisibilityModel={columnVisibilityModel}
          onColumnVisibilityModelChange={handleColumnVisibilityModelChange}
          onColumnWidthChange={(params) => {
            setColumnWidths((prev) => {
              const field = String(params.colDef.field);
              const width = Math.round(params.width);
              if (prev[field] === width) return prev;
              const next = { ...prev, [field]: width };
              savePersistedColumnWidths(columnWidthsKey, next);
              return next;
            });
          }}
          onCellKeyDown={(params, event) => {
            if (!handleMoveGridFocus(eventToBinding(event), String(params.id), String(params.field))) return;
            event.preventDefault();
            event.stopPropagation();
          }}
          onRowDoubleClick={(params) => handleRowDoubleClick(params.row)}
          {...(getRowHeight ? { getRowHeight } : {})}
          slots={{
            // DataGrid slot types don't match our toolbar/overlay props; we pass props via slotProps
            toolbar: ResourceTableToolbar as React.ComponentType<any>, // eslint-disable-line @typescript-eslint/no-explicit-any
            noRowsOverlay: ListStateOverlay as React.ComponentType<any>, // eslint-disable-line @typescript-eslint/no-explicit-any
          }}
          slotProps={{
            toolbar: {
              bulk: bulkAvailable ? {
                active: bulkActive, count: bulkActive ? bulk.selected.size : 0,
                onToggle: () => setBulk(bulkActive ? null : { scope: bulkScope, selected: new Map(), reviewing: null }),
                actions: bulkActionsFor(resourceKey),
                onReview: operation => setBulk(prev => prev?.selected.size ? { ...prev, reviewing: operation } : prev),
              } : undefined,
              filterLabel: effectiveFilterLabel,
              filter,
              onFilterChange: (value: string) => {
                keepFilterFocusRef.current = true;
                setFilter(value);
              },
              filterInputRef,
              onFilterFocus: () => {
                keepFilterFocusRef.current = true;
              },
              onFilterKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
                if (event.key === "Escape") {
                  keepFilterFocusRef.current = false;
                  event.preventDefault();
                  event.stopPropagation();
                  if (event.target instanceof HTMLElement) {
                    event.target.blur();
                  }
                  return;
                }
                if (event.key !== "Enter") return;
                event.preventDefault();
                handleFocusGrid();
              },
              selectedQuickFilter,
              onQuickFilterToggle: toggleQuickFilter,
              refreshSec,
              onRefreshChange: setRefreshSec,
              quickFilters,
              savedViews,
              showSavedViews: savedViewsEnabled,
              selectedSavedViewId,
              selectedSavedViewDirty,
              onSavedViewApply: handleApplySavedView,
              onSavedViewClear: handleClearSavedView,
              onSavedViewSave: handleSaveCurrentView,
              onSavedViewDelete: handleDeleteSavedView,
              disabled: offline,
              showRefresh: !hideRefresh && !dataplaneRevisionPoll,
            } as ResourceTableToolbarProps,
            noRowsOverlay: {
              error,
              accessDenied,
              emptyMessage,
              filteredEmptyMessage,
              rowCount: rows.length,
              filter,
              resourceLabel: effectiveResourceLabel,
            } as Record<string, unknown>,
          }}
        />
      </Box>

      <Box sx={{ mt: 1, display: "flex", justifyContent: "flex-end", alignItems: "center", gap: 1, flexShrink: 0 }}>
        {renderFooterExtra?.(refetch)}
        <Box sx={{ flexGrow: renderFooterExtra ? 1 : 0 }} />
        {!dataplaneRevisionPoll ? (
          <Typography variant="caption" color="text.secondary">
            Last refresh: {lastRefresh ? lastRefresh.toLocaleString() : "-"}
          </Typography>
        ) : null}
      </Box>

      {bulkActive && bulk.reviewing && <BulkActionsDialog operation={bulk.reviewing} resource={resourceKey} context={activeContext} token={token}
        targets={pinnedTargets} onStart={() => setBulk(prev => prev && { ...prev, submitted: true })} onClose={() => setBulk(prev => prev && !prev.submitted ? { ...prev, reviewing: null } : null)} onComplete={refetch} />}
      {renderDrawer({
        selectedId: drawerOpen ? drawerSelectedId : null,
        selectedRow: drawerOpen && drawerSelectedId
          ? (filteredRows.find((r) => r.id === drawerSelectedId) ?? null)
          : null,
        open: drawerOpen,
        onClose: handleCloseDrawer,
        refetch,
      })}

      <Dialog open={saveViewDialogOpen} onClose={handleSaveViewDialogClose} fullWidth maxWidth="xs">
        <DialogTitle>{saveViewExistingId ? "Update Saved View" : "Save Current View"}</DialogTitle>
        <DialogContent sx={{ pt: 1 }}>
          <TextField
            autoFocus
            fullWidth
            size="small"
            label="Name"
            value={saveViewName}
            onChange={(event) => setSaveViewName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              handleSaveViewConfirm();
            }}
          />
        </DialogContent>
        <DialogActions>
          <DialogActionButton action="cancel" onClick={handleSaveViewDialogClose}>Cancel</DialogActionButton>
          <DialogActionButton action="primary" onClick={handleSaveViewConfirm} disabled={!saveViewName.trim()}>
            {saveViewExistingId ? "Update" : "Save"}
          </DialogActionButton>
        </DialogActions>
      </Dialog>

      <Dialog open={Boolean(deleteView)} onClose={handleDeleteViewDialogClose} fullWidth maxWidth="xs">
        <DialogTitle>Delete Saved View</DialogTitle>
        <DialogContent>
          <Typography variant="body2">
            Delete saved view {deleteView ? `"${deleteView.name}"` : ""}?
          </Typography>
        </DialogContent>
        <DialogActions>
          <DialogActionButton action="cancel" onClick={handleDeleteViewDialogClose}>Cancel</DialogActionButton>
          <DialogActionButton action="destructive" onClick={handleDeleteViewConfirm}>Delete</DialogActionButton>
        </DialogActions>
      </Dialog>
    </Paper>
  );
}
