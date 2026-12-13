import DenseSelectField from "../shared/DenseSelectField";
import { useStatisticsConsent, setStatisticsConsent } from "../../installationStatistics";
import { overflowOnlyTabsProps } from "../../theme/tabTokens";
import SettingsAddDialog from "./shared/SettingsAddDialog";
import CloseIcon from "@mui/icons-material/Close";
import HistorySettings from "./HistorySettings";
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Badge,
  Box,
  Checkbox,
  Chip,
  Divider,
  FormControl,
  InputLabel,
  List,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  MenuItem,
  Paper,
  Popover,
  Select,
  Tab,
  Tabs,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
} from "@mui/material";
import type { SelectChangeEvent } from "@mui/material/Select";
import type { Theme } from "@mui/material/styles";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutlineOutlined";
import PaletteOutlinedIcon from "@mui/icons-material/PaletteOutlined";
import QueryStatsIcon from "@mui/icons-material/QueryStats";
import RestartAltIcon from "@mui/icons-material/RestartAlt";
import SyntaxHighlighter from "../shared/SyntaxHighlight";
import {
  addOperatorProfile,
  applyDataplaneProfile,
  applyOperatorProfile,
  compactSignalOverrideForScope,
  defaultDataplaneSettings,
  dataplaneNamespaceWarmResourceKeys,
  dataplaneTTLResourceKeys,
  exportFullProfileJSON,
  newSmartFilterRule,
  normalizeKeyboardSettings,
  parseSettingsTransferJSON,
  sanitizeRegexFlags,
  smartFilterResourceKeysForScope,
  dataplaneSettingsForContext,
  removeOperatorProfile,
  updateOperatorProfileSnapshot,

  type DataplaneProfile,
  type DataplaneContextOverrideSettings,
  type DataplaneSettings,
  type KeyboardSettings,
  type KviewUserSettingsV2,
  type DynamicLinkDefinition,
  type OperatorProfileDefinition,
  type ResourceAutoTagRuleDefinition,
  type ResourceMacroDefinition,
  type ResourceMacroExtractorDefinition,
  type ResourceTagDefinition,
  type SettingsResourceScopeMode,
  type SettingsScopeMode,
  type SignalOverride,
  type SettingsTransferSection,
  type SettingsTransferBundleV1,
  type SmartFilterRule,
  settingsTransferSectionIds,
  settingsTransferSections,
} from "../../settings";
import { useUserSettings } from "../../settingsContext";
import type { AppStateV1 } from "../../state";
import { getResourceLabel, type ListResourceKey } from "../../utils/k8sResources";
import { actionRowSx } from "../../theme/sxTokens";
import InfoHint from "../shared/InfoHint";
import ResourceTagChip from "../shared/ResourceTagChip";
import { AppButton, AppIconButton } from "../shared/AppActions";
import {
  FieldGroup,
  SettingField,
  SettingGrid,
  SettingRow,
  SettingSection,
  SettingsMultiSelect,
  type SettingsMultiSelectOption,
  ScopeTag,
} from "./shared";
import { moveItemById } from "./shared/reorder";
import SettingsItemHeader, { SettingsSortCard, SettingsSortList } from "./shared/SettingsItemHeader";
import {
  deepMerge,
  isPlainObject,
  patchDataplaneSection as applyDataplaneSectionPatch,
  resetDataplaneOverridePath,
  setDataplanePrimitive as applyDataplanePrimitive,
  stripUndefinedDeep,
  updateContextDataplaneOverride,
  updateDataplane,
} from "./dataplaneEdits";
import { apiGet, apiGetWithContext, apiPost } from "../../api";
import { useSettingsTransfer } from "./useSettingsTransfer";
import SettingsImportReviewDialog from "./SettingsImportReviewDialog";
import { parseSettingsImport, type SettingsImportDocument } from "./settingsImportReview";
import type { ApiDataplaneSignalCatalogResponse, DataplaneSignalCatalogItem } from "../../types/api";
import SettingsIcon, { type SettingsIconName } from "./SettingsIcon";
import SignalExclusionsDialog, { type SignalExclusionPreview } from "./SignalExclusionsDialog";
import KeyboardShortcutsEditor from "./KeyboardShortcutsEditor";
import { buildPerformanceDiagnosticsReport } from "../../utils/performanceDiagnostics";
import { sideRailIconSx, sideRailListItemSx, sideRailListTextSx, sideRailPaperSx } from "../shared/sideRail";
import { useKeyboardScope } from "../../keyboard/KeyboardProvider";
import { dynamicKeyboardActionDefinitions } from "../../keyboard/dynamicActions";
import { settingsTabsSx } from "./settingsTabs";
import PodToolsSettingsSection from "./sections/PodToolsSettingsSection";
import CustomActionsSettingsSection from "./sections/CustomActionsSettingsSection";

// Catalog order is persisted as bounded integer priorities, not as an array.
// Keep unaffected priorities when possible, including alphabetically ordered ties.
function moveSignalInScope(prev: KviewUserSettingsV2, catalog: DataplaneSignalCatalogItem[],
  scope: "global" | "context", context: string, from: string, to: string) {
  const contextName = context.trim();
  if (scope === "context" && !contextName) return prev;
  const signals = prev.dataplane.global.signals;
  const current = prev.dataplane.contextOverrides[contextName];
  const overrides = { ...(scope === "global" ? signals.overrides : current?.signals?.overrides) };
  const inherited = (item: DataplaneSignalCatalogItem) =>
    (scope === "context" ? signals.overrides[item.type]?.priority : undefined) ?? item.defaultPriority;
  const priority = (item: DataplaneSignalCatalogItem) => overrides[item.type]?.priority ?? inherited(item);
  const ordered = catalog.map(item => ({ id: item.type, item })).sort((a, b) =>
    priority(a.item) - priority(b.item) || a.item.label.localeCompare(b.item.label));
  const next = moveItemById(ordered, from, to);
  if (next === ordered) return prev;
  const dest = next.findIndex(entry => entry.id === from);
  const desired = next.map(({ item }) => priority(item));
  desired[dest] = priority(ordered[dest].item) + (ordered.findIndex(entry => entry.id === from) < dest ? 1 : -1);
  // Reserve enough room below 100 for any later pair that cannot share a priority.
  const step = next.map(({ item }, i) => Number(i > 0 && next[i - 1].item.label.localeCompare(item.label) >= 0));
  const ceiling = next.map(() => 100);
  for (let i = next.length - 2; i >= 0; i--) ceiling[i] = ceiling[i + 1] - step[i + 1];
  if (ceiling[0] < 0) return prev;
  let previous = 0;
  next.forEach(({ item }, i) => {
    previous = Math.max(previous + step[i], Math.min(ceiling[i], desired[i]));
    if (previous === priority(item)) return;
    const override = compactSignalOverrideForScope({ ...overrides[item.type], priority: previous }, { priority: inherited(item) }, scope);
    if (override) overrides[item.type] = override;
    else delete overrides[item.type];
  });
  if (scope === "global") return updateDataplane(prev, { signals: { ...signals, overrides } });
  const contexts = { ...prev.dataplane.contextOverrides };
  const cleaned = stripUndefinedDeep({ ...current, signals: { ...current?.signals, overrides } });
  if (cleaned) contexts[contextName] = cleaned;
  else delete contexts[contextName];
  return { ...prev, dataplane: { ...prev.dataplane, contextOverrides: contexts } };
}

type EditableHeaderProps = {
  title: string;
  listId: string;
  itemId: string;
  items: { id: string }[];
  onMove: (from: string, to: string) => void;
  onRemove: () => void;
};

function EditableHeader({ title, items, onRemove, ...order }: EditableHeaderProps) {
  return <SettingsItemHeader title={title} itemIds={items.map(item => item.id)} {...order}>
    <AppIconButton tooltip={`Remove ${title}`} label={`Remove ${title}`} intent="destructive" onClick={onRemove}>
      <DeleteOutlineIcon fontSize="inherit" />
    </AppIconButton>
  </SettingsItemHeader>;
}

type CreateEntry = "smartRule" | "tag" | "tagRule" | "macro" | "extractor" | "link" | "profile";

type FieldErrors<T> = Partial<Record<keyof T, string | undefined>>;

type EntryFormProps<T> = {
  title: string;
  initial: () => T;
  fields: (draft: T, change: (patch: Partial<T>) => void, errors: FieldErrors<T>) => React.ReactNode;
  validate: (draft: T) => FieldErrors<T>;
  commit: (draft: T) => void;
  cancel: () => void;
};

function EntryForm<T>({ title, initial, fields, validate, commit, cancel }: EntryFormProps<T>) {
  const [draft, setDraft] = useState(initial);
  const errors = validate(draft);
  const invalid = Object.values(errors).some(Boolean);
  return (
    <SettingsAddDialog title={title} onCancel={cancel} disabled={invalid} onAdd={() => {
      if (invalid) return;
      commit(draft);
      cancel();
    }}>
      <Box sx={{ display: "grid", gap: 1.5 }}>
        {fields(draft, (patch) => setDraft((prev) => ({ ...prev, ...patch })), errors)}
      </Box>
    </SettingsAddDialog>
  );
}

function requiredError(value: string) {
  return value.trim() ? undefined : "Required";
}

function macroNameError(name: string) {
  if (!name.trim()) return "Required";
  return /^[A-Z][A-Z0-9_]{0,63}$/.test(name) ? undefined : "Enter a macro name starting with a letter, using up to 64 letters, numbers or underscores.";
}

function linkTemplateError(template: string) {
  const text = template.trim();
  if (!text) return "Required";
  // A leading macro may itself supply the protocol and host.
  const refs = /\$(?:\{[A-Z][A-Z0-9_]*\}|[A-Z][A-Z0-9_]*)/g;
  const sample = text.replace(refs, (_ref, offset: number) => offset === 0 ? "https://example.test" : "example");
  try {
    if (["https:", "http:"].includes(new URL(sample).protocol)) return undefined;
  } catch { /* incomplete URL */ }
  return "Use an HTTP(S) URL or a macro-based URL template.";
}

function creationPatternError(rule: { pattern: string; flags: string }) {
  return requiredError(rule.pattern) ?? rulePatternError(rule) ?? undefined;
}

function sourceErrors(rule: ResourceAutoTagRuleDefinition | ResourceMacroExtractorDefinition) {
  return {
    key: rule.source !== "name" ? requiredError(rule.key) : undefined,
    pattern: creationPatternError(rule),
  };
}

type SettingsSection = "appearance" | "profiles" | "keyboard" | "smartFilters" | "resourceTags" | "linksMacros" | "commands" | "actions" | "dataplane" | "importExport";
type DataplaneTab = "overview" | "enrichment" | "metrics" | "signals" | "history" | "cache";
type LinksMacrosTab = "manual" | "extractors" | "links";
type ResourceTagsTab = "manual" | "auto";

type Props = {
  token: string;
  contexts: Array<{ name: string }>;
  namespaces: string[];
  activeContext: string;
  activeNamespace: string;
  appState: AppStateV1;
  setAppState: React.Dispatch<React.SetStateAction<AppStateV1>>;
  onImportAppState?: (state: AppStateV1) => void;
  onClose: () => void;
};

function dataplaneWarmResourceLabel(kind: string): string {
  if (kind === "helmreleases") return "Helm Releases";
  return getResourceLabel(kind as ListResourceKey);
}

function dataplaneProfileLabel(profile: DataplaneProfile): string {
  switch (profile) {
    case "manual":
      return "Manual";
    case "balanced":
      return "Balanced";
    case "wide":
      return "Wide";
    case "diagnostic":
      return "Diagnostic";
    case "focused":
    default:
      return "Focused";
  }
}

function dataplaneProfileEnrichmentText(profile: DataplaneProfile): string {
  switch (profile) {
    case "manual":
      return "Manual mode disables automatic background work; live reads still populate snapshots when you open lists.";
    case "balanced":
      return "Balanced warms more active/recent/favourite namespace targets and runs a very slow idle sweep, with adaptive pressure protection keeping foreground reads first.";
    case "wide":
      return "Wide warms all namespaced dataplane list kinds and enables broader idle sweep coverage; adaptive health can limit or pause background work under API pressure.";
    case "diagnostic":
      return "Diagnostic is intentionally high-load for troubleshooting broad cluster state, including system namespaces during sweep; use when API budget allows it.";
    case "focused":
    default:
      return "Focused keeps high-value data warm for the active namespace, recent namespaces, and favourites, with sweep off by default.";
  }
}

function profileTimestampLabel(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "Unknown";
  return new Date(value).toLocaleString();
}

const sections: Array<{ id: SettingsSection; label: string; icon: SettingsIconName }> = [
  { id: "appearance", label: "Appearance", icon: "appearance" },
  { id: "profiles", label: "Profiles", icon: "profile" },
  { id: "keyboard", label: "Keyboard", icon: "keyboard" },
  { id: "smartFilters", label: "Smart Filters", icon: "smartFilters" },
  { id: "resourceTags", label: "Resource Tags", icon: "resourceTags" },
  { id: "linksMacros", label: "Links & Macros", icon: "linksMacros" },
  { id: "commands", label: "Pod Debug & Commands", icon: "commands" },
  { id: "actions", label: "Custom Actions", icon: "actions" },
  { id: "dataplane", label: "Dataplane", icon: "dataplane" },
  { id: "importExport", label: "Import / Export", icon: "importExport" },
];

const dataplaneTabs: Array<{ value: DataplaneTab; label: string; icon: SettingsIconName }> = [
  { value: "overview", label: "Overview", icon: "overview" },
  { value: "enrichment", label: "Enrichment", icon: "enrichment" },
  { value: "metrics", label: "Metrics", icon: "metrics" },
  { value: "signals", label: "Signals", icon: "signals" },
  { value: "history", label: "History", icon: "signals" },
  { value: "cache", label: "Cache", icon: "cache" },
];

const linksMacrosTabs: Array<{ value: LinksMacrosTab; label: string; icon: SettingsIconName }> = [
  { value: "manual", label: "Manual Macros", icon: "linksMacros" },
  { value: "extractors", label: "Extracted Macros", icon: "smartFilters" },
  { value: "links", label: "Dynamic Links", icon: "linksMacros" },
];

const resourceTagsTabs: Array<{ value: ResourceTagsTab; label: string; icon: SettingsIconName }> = [
  { value: "manual", label: "Manual Tags", icon: "resourceTags" },
  { value: "auto", label: "Auto-Tagging", icon: "smartFilters" },
];

const resourceTagColorPresets = [
  "#1e88e5",
  "#43a047",
  "#fb8c00",
  "#8e24aa",
  "#00acc1",
  "#e53935",
  "#3949ab",
  "#7cb342",
  "#f4511e",
  "#6d4c41",
  "#00897b",
  "#5e35b1",
  "#c0ca33",
  "#d81b60",
  "#546e7a",
  "#039be5",
];

const headerRowSx = { display: "flex", alignItems: "center", gap: 0.75, flexWrap: "wrap" } as const;
const settingsStackSx = { display: "flex", flexDirection: "column", gap: 1.25 } as const;
const settingsPanelChromeSx = {
  border: "1px solid var(--panel-border)",
  borderRadius: 2,
  p: 1.5,
} as const;
const settingsItemCardSx = { ...settingsPanelChromeSx, display: "flex", flexDirection: "column", gap: 1 } as const;
const settingsSubsectionHeaderSx = { ...headerRowSx, mt: 0.5, minHeight: 32 } as const;
const settingsSummaryPanelSx = { ...settingsPanelChromeSx, display: "grid", gap: 0.75 } as const;



const settingsShellSx = {
  flex: 1,
  minHeight: 0,
  display: "flex",
  overflow: "hidden",
  backgroundColor: "var(--bg-primary)",
};

const settingsMainSurfaceSx = {
  flex: 1,
  minWidth: 0,
  overflow: "auto",
  p: 1.25,
  backgroundColor: "background.paper",
  backgroundImage: (theme: Theme) =>
    theme.palette.mode === "dark" ? "linear-gradient(rgba(255, 255, 255, 0.05), rgba(255, 255, 255, 0.05))" : "none",
  "& .MuiPaper-root": {
    backgroundColor: "background.paper",
    backgroundImage: (theme: Theme) =>
      theme.palette.mode === "dark" ? "linear-gradient(rgba(255, 255, 255, 0.05), rgba(255, 255, 255, 0.05))" : "none",
  },
};


function resourceMultiSelectOptions(keys: readonly ListResourceKey[]): Array<SettingsMultiSelectOption<ListResourceKey>> {
  return keys.map((key) => ({ value: key, label: getResourceLabel(key) }));
}

function updateAppearance(
  settings: KviewUserSettingsV2,
  patch: Partial<KviewUserSettingsV2["appearance"]>,
): KviewUserSettingsV2 {
  return {
    ...settings,
    appearance: { ...settings.appearance, ...patch },
  };
}

function updateSmartFilters(
  settings: KviewUserSettingsV2,
  patch: Partial<KviewUserSettingsV2["smartFilters"]>,
): KviewUserSettingsV2 {
  return {
    ...settings,
    smartFilters: { ...settings.smartFilters, ...patch },
  };
}

function updateResourceTags(
  settings: KviewUserSettingsV2,
  patch: Partial<KviewUserSettingsV2["resourceTags"]>,
): KviewUserSettingsV2 {
  return {
    ...settings,
    resourceTags: { ...settings.resourceTags, ...patch },
  };
}

function updateResourceMacros(
  settings: KviewUserSettingsV2,
  patch: Partial<KviewUserSettingsV2["resourceMacros"]>,
): KviewUserSettingsV2 {
  return {
    ...settings,
    resourceMacros: { ...settings.resourceMacros, ...patch },
  };
}

function updateDynamicLinks(
  settings: KviewUserSettingsV2,
  patch: Partial<KviewUserSettingsV2["dynamicLinks"]>,
): KviewUserSettingsV2 {
  return {
    ...settings,
    dynamicLinks: { ...settings.dynamicLinks, ...patch },
  };
}

function updateKeyboard(
  settings: KviewUserSettingsV2,
  patch: Partial<KeyboardSettings>,
): KviewUserSettingsV2 {
  return {
    ...settings,
    keyboard: normalizeKeyboardSettings({ ...settings.keyboard, ...patch }),
  };
}

function suggestedResourceTagColor(usedColors: readonly string[]): string {
  const used = new Set(usedColors.map((color) => color.toLowerCase()));
  return resourceTagColorPresets.find((color) => !used.has(color.toLowerCase())) || resourceTagColorPresets[used.size % resourceTagColorPresets.length];
}

function newResourceTagDefinition(usedColors: readonly string[]): ResourceTagDefinition {
  return {
    id: `tag-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: "",
    color: suggestedResourceTagColor(usedColors),
  };
}

function newResourceAutoTagRule(): ResourceAutoTagRuleDefinition {
  return {
    id: `auto-tag-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    enabled: true,
    tagIds: [],
    context: "",
    resources: [],
    source: "name",
    key: "",
    pattern: "",
    flags: "",
  };
}

function ResourceTagColorPicker({
  color,
  definitions,
  index,
  onChange,
  compact = false,
}: {
  color: string;
  definitions: ResourceTagDefinition[];
  index: number;
  onChange: (color: string) => void;
  compact?: boolean;
}) {
  const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null);
  const normalizedColor = /^#[0-9a-fA-F]{6}$/.test(color) ? color : "#607d8b";
  const open = Boolean(anchorEl);

  return (
    <>
      {compact ? (
        <AppIconButton
          tooltip={`Edit tag color ${normalizedColor}`}
          label={`Edit tag color ${normalizedColor}`}
          onClick={(event) => setAnchorEl(event.currentTarget)}
          sx={{
            width: 32,
            height: 32,
            border: "1px solid",
            borderColor: "divider",
            borderRadius: 1,
            flex: "0 0 auto",
          }}
        >
          <Box
            aria-hidden
            sx={{
              width: 18,
              height: 18,
              borderRadius: "50%",
              bgcolor: normalizedColor,
              border: "1px solid",
              borderColor: "divider",
            }}
          />
        </AppIconButton>
      ) : (
        <AppButton
          startIcon={
            <Box
              aria-hidden
              sx={{
                width: 16,
                height: 16,
                borderRadius: "50%",
                bgcolor: normalizedColor,
                border: "1px solid",
                borderColor: "divider",
              }}
            />
          }
          endIcon={<PaletteOutlinedIcon fontSize="small" />}
          onClick={(event) => setAnchorEl(event.currentTarget)}
          sx={{ justifyContent: "space-between", minWidth: 132 }}
        >
          {color}
        </AppButton>
      )}
      <Popover
        open={open}
        anchorEl={anchorEl}
        onClose={() => setAnchorEl(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "left" }}
        transformOrigin={{ vertical: "top", horizontal: "left" }}
        slotProps={{
          paper: {
            sx: {
              p: 1.25,
              width: 276,
              display: "flex",
              flexDirection: "column",
              gap: 1.25,
            },
          },
        }}
      >
        <Box sx={{ display: "grid", gridTemplateColumns: "72px minmax(0, 1fr)", gap: 1 }}>
          <TextField
            type="color"
            size="small"
            label="Pick"
            value={normalizedColor}
            onChange={(event) => onChange(event.target.value)}
            sx={{ "& input": { cursor: "pointer" } }}
          />
          <TextField
            size="small"
            label="Hex"
            value={color}
            onChange={(event) => onChange(event.target.value)}
          />
        </Box>
        <Box>
          <Typography variant="caption" color="text.secondary" sx={{ display: "block", mb: 0.5 }}>
            Suggested colors
          </Typography>
          <Box sx={{ display: "grid", gridTemplateColumns: "repeat(8, 1fr)", gap: 0.5 }}>
            {resourceTagColorPresets.map((presetColor) => {
              const selected = color.toLowerCase() === presetColor.toLowerCase();
              const usedByOther = definitions.some((other, otherIndex) =>
                otherIndex !== index && other.color.toLowerCase() === presetColor.toLowerCase(),
              );
              return (
                <AppIconButton
                  key={presetColor}
                  tooltip={usedByOther ? `${presetColor} already used` : presetColor}
                  label={`Use tag color ${presetColor}`}
                  onClick={() => {
                    onChange(presetColor);
                    setAnchorEl(null);
                  }}
                  sx={{
                    width: 26,
                    height: 26,
                    border: "1px solid",
                    borderColor: selected ? "primary.main" : "divider",
                    opacity: usedByOther && !selected ? 0.45 : 1,
                  }}
                >
                  <Box
                    aria-hidden
                    sx={{
                      width: 16,
                      height: 16,
                      borderRadius: "50%",
                      bgcolor: presetColor,
                      boxShadow: selected ? "0 0 0 2px var(--bg-primary), 0 0 0 4px currentColor" : "none",
                    }}
                  />
                </AppIconButton>
              );
            })}
          </Box>
        </Box>
      </Popover>
    </>
  );
}

function newResourceMacroDefinition(): ResourceMacroDefinition {
  return {
    id: `macro-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    enabled: true,
    macroName: "",
    value: "",
    scope: { scope: "global", context: "", namespace: "", node: "", resource: "", name: "" },
  };
}

function newResourceMacroExtractor(): ResourceMacroExtractorDefinition {
  return {
    id: `extractor-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    enabled: true,
    macroName: "",
    resources: [],
    source: "name",
    key: "",
    pattern: "",
    flags: "",
    valueTemplate: "$1",
    transform: "none",
  };
}

function newDynamicLinkDefinition(): DynamicLinkDefinition {
  return {
    id: `link-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    enabled: true,
    label: "",
    urlTemplate: "",
  };
}

function parseResourceList(value: string): ListResourceKey[] {
  const allowed = new Set(smartFilterResourceKeysForScope("all"));
  return Array.from(new Set(value.split(",").map((item) => item.trim()).filter((item): item is ListResourceKey =>
    allowed.has(item as ListResourceKey),
  )));
}

function selectValues(primary: string, values: readonly string[]): string[] {
  return Array.from(new Set([primary, ...values].map((value) => value.trim()).filter(Boolean)));
}

function rulePatternError(rule: { pattern: string; flags: string }): string | null {
  if (!rule.pattern.trim()) return "Pattern is required.";
  try {
    new RegExp(rule.pattern, rule.flags);
    return null;
  } catch (err) {
    return (err as Error).message || "Invalid regex.";
  }
}


function smartFilterResourceHelperText(scope: SettingsScopeMode): string {
  switch (scope) {
    case "cluster":
      return "Cluster-scoped resources only.";
    case "namespace":
      return "Namespace-scoped resources only.";
    case "all":
    default:
      return "All list resources.";
  }
}

function transferSectionSummary(bundle: SettingsTransferBundleV1, sectionID: SettingsTransferSection): string {
  const section = bundle.sections[sectionID];
  switch (sectionID) {
    case "resourceTags": {
      const tags = bundle.sections.resourceTags;
      if (!tags) return "No resource tags";
      const assignments = Object.keys(tags.assignments).length;
      return `${tags.definitions.length} tag${tags.definitions.length === 1 ? "" : "s"}, ${assignments} assignment${assignments === 1 ? "" : "s"}`;
    }
    case "favourites": {
      const favourites = bundle.sections.favourites?.favouriteNamespacesByContext || {};
      const contexts = Object.keys(favourites).length;
      const namespaces = Object.values(favourites).reduce((sum, items) => sum + items.length, 0);
      return `${namespaces} namespace${namespaces === 1 ? "" : "s"} across ${contexts} context${contexts === 1 ? "" : "s"}`;
    }
    case "smartFilters": {
      const count = bundle.sections.smartFilters?.rules.length || 0;
      return `${count} rule${count === 1 ? "" : "s"}`;
    }
    case "customCommands": {
      const count = bundle.sections.customCommands?.commands.length || 0;
      return `${count} command${count === 1 ? "" : "s"}`;
    }
    case "customActions": {
      const count = bundle.sections.customActions?.actions.length || 0;
      return `${count} action${count === 1 ? "" : "s"}`;
    }
    case "keyboard": {
      const keyboard = bundle.sections.keyboard;
      if (!keyboard) return "No keyboard shortcuts";
      const overrideCount = Object.keys(keyboard.overrides).length;
      return `${keyboard.preset} preset, ${overrideCount} override${overrideCount === 1 ? "" : "s"}`;
    }
    case "signalSettings": {
      const signalSettings = bundle.sections.signalSettings;
      if (!signalSettings) return "No signal settings";
      const globalOverrides = Object.keys(signalSettings.global.overrides || {}).length;
      const contextOverrides = Object.keys(signalSettings.contextOverrides || {}).length;
      return `${globalOverrides} global override${globalOverrides === 1 ? "" : "s"}, ${contextOverrides} context override${contextOverrides === 1 ? "" : "s"}`;
    }
    case "signalSuppressions": {
      const suppressions = bundle.sections.signalSuppressions;
      if (!suppressions) return "No signal suppressions";
      const count = Object.keys(suppressions.items).length;
      const source = suppressions.sourceContext || "portable snapshot";
      return `${count} suppression${count === 1 ? "" : "s"} from ${source}`;
    }
    case "signalAcknowledgements": {
      const contexts = bundle.sections.signalAcknowledgements || {};
      const contextCount = Object.keys(contexts).length;
      const ackCount = Object.values(contexts).reduce((sum, records) => sum + Object.keys(records).length, 0);
      return `${ackCount} acknowledgement${ackCount === 1 ? "" : "s"} across ${contextCount} context${contextCount === 1 ? "" : "s"}`;
    }
    case "signalHistory": {
      const contexts = bundle.sections.signalHistory || {};
      const contextCount = Object.keys(contexts).length;
      const signalCount = Object.values(contexts).reduce((sum, records) => sum + Object.keys(records).length, 0);
      return `${signalCount} signal memor${signalCount === 1 ? "y" : "ies"} across ${contextCount} context${contextCount === 1 ? "" : "s"}`;
    }
    case "investigationSnapshots": {
      const snapshots = bundle.sections.investigationSnapshots || [];
      const contextCount = new Set(snapshots.map((snapshot) => snapshot.context || "local")).size;
      return `${snapshots.length} snapshot${snapshots.length === 1 ? "" : "s"} across ${contextCount} context${contextCount === 1 ? "" : "s"}`;
    }
    default:
      return section ? "Included" : "Not included";
  }
}

function HighlightedJsonTextArea({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  const highlightRef = useRef<HTMLDivElement | null>(null);
  const code = value || " ";

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 0.5 }}>
      <Typography variant="subtitle2">Paste JSON</Typography>
      <Box
        sx={{
          position: "relative",
          height: 220,
          minHeight: 140,
          maxHeight: 520,
          resize: "vertical",
          overflow: "hidden",
          border: "1px solid var(--code-border)",
          borderRadius: 1,
          backgroundColor: "var(--code-bg)",
          "&:focus-within": {
            borderColor: "primary.main",
            boxShadow: (activeTheme) => `0 0 0 1px ${activeTheme.palette.primary.main}`,
          },
        }}
      >
        <Box
          ref={highlightRef}
          aria-hidden="true"
          sx={{
            position: "absolute",
            inset: 0,
            overflow: "auto",
            pointerEvents: "none",
            "& pre, & code, & .token": {
              textShadow: "none !important",
            },
            "& pre": {
              minHeight: "100%",
            },
          }}
        >
          <SyntaxHighlighter
            language="json"
            customStyle={{
              margin: 0,
              minHeight: "100%",
              background: "transparent",
              color: "var(--code-text)",
              textShadow: "none",
              fontSize: "0.82rem",
              lineHeight: 1.5,
              padding: "12px",
            }}
            codeTagProps={{
              style: { color: "var(--code-text)", textShadow: "none" },
            }}
          >
            {code}
          </SyntaxHighlighter>
        </Box>
        <Box
          component="textarea"
          aria-label="Paste JSON"
          spellCheck={false}
          value={value}
          onChange={(event: React.ChangeEvent<HTMLTextAreaElement>) => onChange(event.target.value)}
          onScroll={(event: React.UIEvent<HTMLTextAreaElement>) => {
            if (!highlightRef.current) return;
            highlightRef.current.scrollTop = event.currentTarget.scrollTop;
            highlightRef.current.scrollLeft = event.currentTarget.scrollLeft;
          }}
          sx={{
            position: "absolute",
            inset: 0,
            width: "100%",
            height: "100%",
            m: 0,
            p: "12px",
            border: 0,
            outline: 0,
            resize: "none",
            overflow: "auto",
            boxSizing: "border-box",
            backgroundColor: "transparent",
            color: "transparent",
            caretColor: "var(--text-primary)",
            fontFamily: "monospace",
            fontSize: "0.82rem",
            lineHeight: 1.5,
            whiteSpace: "pre",
            tabSize: 2,
            "&::selection": {
              backgroundColor: "rgba(25, 118, 210, 0.28)",
              color: "transparent",
            },
          }}
        />
      </Box>
    </Box>
  );
}

export default function SettingsView({
  token,
  contexts,
  namespaces,
  activeContext,
  activeNamespace,
  appState,
  setAppState,
  onImportAppState,
  onClose,
}: Props) {
  const { settings, setSettings, replaceSettings, resetSettings } = useUserSettings();
  const statisticsEnabled = useStatisticsConsent();
  const dynamicKeyboardActions = useMemo(
    () => dynamicKeyboardActionDefinitions(
      settings.customCommands.commands,
      settings.customActions.actions,
    ),
    [settings.customActions.actions, settings.customCommands.commands],
  );
  const [section, setSection] = useState<SettingsSection>("appearance");
  const [dataplaneTab, setDataplaneTab] = useState<DataplaneTab>("overview");
  const [linksMacrosTab, setLinksMacrosTab] = useState<LinksMacrosTab>("manual");
  const [resourceTagsTab, setResourceTagsTab] = useState<ResourceTagsTab>("manual");
  const [creating, setCreating] = useState<CreateEntry | null>(null);
  const [importText, setImportText] = useState("");
  const [importMessage, setImportMessage] = useState<{ severity: "success" | "error"; text: string } | null>(null);
  const [transferSections, setTransferSections] = useState<SettingsTransferSection[]>(["resourceTags", "favourites"]);
  const [pendingImport, setPendingImport] = useState<{
    document: SettingsImportDocument; text: string; context: string; token: string;
  } | null>(null);
  const importGeneration = useRef(0);
  useLayoutEffect(() => {
    setPendingImport(null);
    return () => { importGeneration.current += 1; };
  }, [activeContext, token]);
  const [signalHistoryResetBusy, setSignalHistoryResetBusy] = useState(false);
  const [signalHistoryMessage, setSignalHistoryMessage] = useState<{ severity: "success" | "error"; text: string } | null>(null);
  const [performanceSnapshot, setPerformanceSnapshot] = useState("");
  const [performanceSnapshotError, setPerformanceSnapshotError] = useState("");
  const [performanceSnapshotLoading, setPerformanceSnapshotLoading] = useState(false);
  const [signalCatalog, setSignalCatalog] = useState<DataplaneSignalCatalogItem[]>([]);
  const [signalCatalogError, setSignalCatalogError] = useState<string | null>(null);
  const [dataplaneEditScope, setDataplaneEditScope] = useState<"global" | "context">("global");
  const [signalCatalogQuery, setSignalCatalogQuery] = useState("");
  const [signalExclusionsEditor, setSignalExclusionsEditor] = useState<{ type: string; label: string } | null>(null);

  const contextOptions = useMemo(
    () => Array.from(new Set([activeContext, ...contexts.map((c) => c.name)].filter(Boolean))),
    [activeContext, contexts],
  );
  const namespaceOptions = useMemo(
    () => Array.from(new Set([activeNamespace, ...namespaces].filter(Boolean))).sort((a, b) => a.localeCompare(b)),
    [activeNamespace, namespaces],
  );

  useKeyboardScope(useMemo(() => ({
    id: "settings-view",
    label: "Settings",
    kind: "settings",
    suppressGlobalShortcuts: true,
    suppressContextShortcuts: true,
    onEscape: creating ? () => setCreating(null) : onClose,
  }), [creating, onClose]));

  useEffect(() => {
    if (section !== "dataplane" || dataplaneTab !== "signals") return;
    let cancelled = false;
    apiGetWithContext<ApiDataplaneSignalCatalogResponse>("/api/dataplane/signals/catalog", token, activeContext)
      .then((res) => {
        if (cancelled) return;
        setSignalCatalog(res.items || []);
        setSignalCatalogError(null);
      })
      .catch((err) => {
        if (cancelled) return;
        setSignalCatalogError((err as Error).message || "Failed to load signal catalog.");
      });
    return () => {
      cancelled = true;
    };
  }, [activeContext, dataplaneTab, section, settings.dataplane.global.signals.overrides, settings.dataplane.contextOverrides, token]);

  const setRule = (index: number, patch: Partial<SmartFilterRule>) => {
    setSettings((prev) => {
      const rules = prev.smartFilters.rules.map((rule, i) => (i === index ? { ...rule, ...patch } : rule));
      return updateSmartFilters(prev, { rules });
    });
  };

  const patchDataplaneSection = <K extends keyof DataplaneSettings>(
    key: K,
    patch: Partial<DataplaneSettings[K]>,
  ) => {
    setSettings((prev) => applyDataplaneSectionPatch(prev, dataplaneEditScope, activeContext, key, patch));
  };

  const setDataplanePrimitive = <K extends keyof DataplaneSettings>(key: K, value: DataplaneSettings[K]) => {
    setSettings((prev) => applyDataplanePrimitive(prev, dataplaneEditScope, activeContext, key, value));
  };

  const setNamespaceEnrichment = (patch: Partial<DataplaneSettings["namespaceEnrichment"]>) => {
    patchDataplaneSection("namespaceEnrichment", patch);
  };

  const setNamespaceSweep = (patch: Partial<DataplaneSettings["namespaceEnrichment"]["sweep"]>) => {
    patchDataplaneSection("namespaceEnrichment", {
      sweep: patch as DataplaneSettings["namespaceEnrichment"]["sweep"],
    });
  };

  const setAllContextEnrichment = (patch: Partial<DataplaneSettings["allContextEnrichment"]>) => {
    patchDataplaneSection("allContextEnrichment", patch);
  };

  const setDataplaneSnapshots = (patch: Partial<DataplaneSettings["snapshots"]>) => {
    patchDataplaneSection("snapshots", patch);
  };

  const setDataplanePersistence = (patch: Partial<DataplaneSettings["persistence"]>) => {
    patchDataplaneSection("persistence", patch);
  };

  const setDataplaneObservers = (patch: Partial<DataplaneSettings["observers"]>) => {
    patchDataplaneSection("observers", patch);
  };

  const setDataplaneBudget = (patch: Partial<DataplaneSettings["backgroundBudget"]>) => {
    patchDataplaneSection("backgroundBudget", patch);
  };

  const setDataplaneDashboard = (patch: Partial<DataplaneSettings["dashboard"]>) => {
    patchDataplaneSection("dashboard", patch);
  };
  const setDataplaneMetrics = (patch: Partial<DataplaneSettings["metrics"]>) => {
    patchDataplaneSection("metrics", patch);
  };

  const setContextMetricsEnabled = (enabled: boolean) => {
    setDataplaneMetrics({ enabled });
  };

  const resetContextMetricsOverride = () => {
    setSettings((prev) => {
      if (dataplaneEditScope !== "context") return prev;
      return updateContextDataplaneOverride(prev, activeContext, (current) => ({ ...current, metrics: undefined }));
    });
  };
  const setDataplaneSignals = (patch: Partial<DataplaneSettings["signals"]>) => {
    setSettings((prev) => {
      const sanitizeSignals = (next: DataplaneSettings["signals"]) => {
        if (next.quotaCriticalPercent <= next.quotaWarnPercent) {
          const defaults = defaultDataplaneSettings().signals;
          next.quotaWarnPercent = defaults.quotaWarnPercent;
          next.quotaCriticalPercent = defaults.quotaCriticalPercent;
        }
        if (next.detectors.resource_quota_pressure.criticalPercent <= next.detectors.resource_quota_pressure.warnPercent) {
          const defaults = defaultDataplaneSettings().signals;
          next.detectors.resource_quota_pressure.warnPercent = defaults.detectors.resource_quota_pressure.warnPercent;
          next.detectors.resource_quota_pressure.criticalPercent = defaults.detectors.resource_quota_pressure.criticalPercent;
        }
        return next;
      };
      if (dataplaneEditScope === "global") {
        return updateDataplane(prev, {
          signals: sanitizeSignals(deepMerge(prev.dataplane.global.signals, patch)),
        });
      }
      const contextSignals = dataplaneSettingsForContext(prev.dataplane, activeContext).signals;
      return updateContextDataplaneOverride(prev, activeContext, (current) => ({
        ...current,
        signals: sanitizeSignals(
          deepMerge(contextSignals, patch),
        ),
      }));
    });
  };

  const setSignalOverride = (
    signalType: string,
    scope: "global" | "context",
    patch: Partial<SignalOverride>,
    inherited: Partial<SignalOverride> = {},
  ) => {
    if (!signalType) return;
    setSettings((prev) => {
      const signals = prev.dataplane.global.signals;
      const cleanOverride = (override: SignalOverride): SignalOverride | null => (
        compactSignalOverrideForScope({ ...override, ...patch }, inherited, scope)
      );
      if (scope === "global") {
        const overrides = { ...signals.overrides };
        const next = cleanOverride(overrides[signalType] || {});
        if (next) overrides[signalType] = next;
        else delete overrides[signalType];
        return updateDataplane(prev, { signals: { ...signals, overrides } });
      }
      const contextName = activeContext.trim();
      if (!contextName) return prev;
      const contextOverrides = { ...prev.dataplane.contextOverrides };
      const current = { ...(contextOverrides[contextName]?.signals?.overrides || {}) };
      const next = cleanOverride(current[signalType] || {});
      if (next) current[signalType] = next;
      else delete current[signalType];
      const existing = contextOverrides[contextName] || {};
      const nextOverride: DataplaneContextOverrideSettings = {
        ...existing,
        signals: Object.keys(current).length > 0
          ? { ...(existing.signals || {}), overrides: current }
          : undefined,
      };
      const cleaned = stripUndefinedDeep(nextOverride);
      if (cleaned) contextOverrides[contextName] = cleaned;
      else delete contextOverrides[contextName];
      return { ...prev, dataplane: { ...prev.dataplane, contextOverrides } };
    });
  };

  const resetSignalOverride = (signalType: string, scope: "global" | "context") => {
    setSettings((prev) => {
      const signals = prev.dataplane.global.signals;
      if (scope === "global") {
        const overrides = { ...signals.overrides };
        delete overrides[signalType];
        return updateDataplane(prev, { signals: { ...signals, overrides } });
      }
      const contextName = activeContext.trim();
      if (!contextName) return prev;
      const contextOverrides = { ...prev.dataplane.contextOverrides };
      const current = { ...(contextOverrides[contextName]?.signals?.overrides || {}) };
      delete current[signalType];
      const existing = contextOverrides[contextName] || {};
      const nextOverride: DataplaneContextOverrideSettings = {
        ...existing,
        signals: Object.keys(current).length > 0
          ? { ...(existing.signals || {}), overrides: current }
          : undefined,
      };
      const cleaned = stripUndefinedDeep(nextOverride);
      if (cleaned) contextOverrides[contextName] = cleaned;
      else delete contextOverrides[contextName];
      return { ...prev, dataplane: { ...prev.dataplane, contextOverrides } };
    });
  };

  const transferBundle = useMemo(() => {
    if (!importText.trim()) return null;
    try {
      return parseSettingsTransferJSON(importText);
    } catch {
      return null;
    }
  }, [importText]);

  const toggleTransferSection = (
    sectionID: SettingsTransferSection,
    value: boolean,
    setter: React.Dispatch<React.SetStateAction<SettingsTransferSection[]>>,
  ) => {
    setter((prev) => {
      const exists = prev.includes(sectionID);
      if (value && !exists) return [...prev, sectionID];
      if (!value && exists) return prev.filter((id) => id !== sectionID);
      return prev;
    });
  };

  const { exportTransferSettings } = useSettingsTransfer({
    token, activeContext, contextOptions, settings, appState, transferSections,
    transferImportSections: [], transferStrategy: "useImported",
    replaceSettings, setAppState, setImportText, setImportMessage, setTransferDialogMessage: setImportMessage,
  });

  const closeImportReview = () => {
    importGeneration.current += 1;
    setPendingImport(null);
  };

  const resetActiveContextSignalHistory = async () => {
    if (!activeContext || signalHistoryResetBusy) return;
    if (!window.confirm(`Reset all local signal memory for ${activeContext}? This does not change Kubernetes resources or saved investigations.`)) return;
    setSignalHistoryResetBusy(true);
    setSignalHistoryMessage(null);
    try {
      const res = await apiPost<{ active: string; deleted: number }>(
        "/api/dataplane/signals/history/reset",
        token,
        {},
      );
      setSignalHistoryMessage({
        severity: "success",
        text: `Reset ${res.deleted || 0} signal memor${res.deleted === 1 ? "y" : "ies"} for ${res.active || activeContext}.`,
      });
    } catch (err) {
      setSignalHistoryMessage({ severity: "error", text: (err as Error).message || "Failed to reset signal memory." });
    } finally {
      setSignalHistoryResetBusy(false);
    }
  };

  const importSettingsText = (text: string) => {
    importGeneration.current += 1;
    setPendingImport(null);
    try {
      const document = parseSettingsImport(text);
      setImportText(text);
      setImportMessage(null);
      setPendingImport({ document, text, context: activeContext, token });
    } catch (err) {
      setImportMessage({ severity: "error", text: (err as Error).message || "Import failed." });
    }
  };

  const importSettingsFile = async (file: File | null | undefined) => {
    if (!file) return;
    const generation = ++importGeneration.current;
    setPendingImport(null);
    setImportMessage(null);
    try {
      const text = await file.text();
      if (generation !== importGeneration.current) return;
      importSettingsText(text);
    } catch (err) {
      if (generation !== importGeneration.current) return;
      setImportMessage({ severity: "error", text: (err as Error).message || "Failed to read settings file." });
    }
  };

  const capturePerformanceSnapshot = async () => {
    setPerformanceSnapshotLoading(true);
    setPerformanceSnapshotError("");
    try {
      let backend: unknown;
      let backendError = "";
      try {
        backend = await apiGet<unknown>("/api/performance/snapshot", token, { useDefaultContext: false });
      } catch (err) {
        backendError = (err as Error | undefined)?.message || "Backend snapshot failed.";
      }
      setPerformanceSnapshot(JSON.stringify(buildPerformanceDiagnosticsReport(backend, backendError), null, 2));
    } catch (err) {
      setPerformanceSnapshotError((err as Error | undefined)?.message || "Failed to capture performance snapshot.");
    } finally {
      setPerformanceSnapshotLoading(false);
    }
  };

  const copyPerformanceSnapshot = async () => {
    if (!performanceSnapshot) return;
    try {
      await window.navigator.clipboard.writeText(performanceSnapshot);
    } catch (err) {
      setPerformanceSnapshotError((err as Error | undefined)?.message || "Failed to copy performance snapshot.");
    }
  };

  const renderAppearance = () => (
    <Box sx={settingsStackSx}>
      <SettingSection title="Display" icon={<SettingsIcon name="appearance" />}>
        <SettingRow
          label="Seasonal logos"
          hint="Decorate the header logo in the weeks leading up to holidays, using your local date."
          checked={settings.appearance.seasonalLogosEnabled}
          onChange={(v) => setSettings((prev) => updateAppearance(prev, { seasonalLogosEnabled: v }))}
        />
        <SettingRow
          label="Smart YAML collapse"
          hint="Auto-collapses noisy sections (e.g. managedFields) in resource YAML panels and enables per-block fold toggles"
          checked={settings.appearance.yamlSmartCollapse}
          onChange={(v) => setSettings((prev) => updateAppearance(prev, { yamlSmartCollapse: v }))}
        />
      </SettingSection>

      <SettingSection title="Navigation">
        <SettingRow
          label="Smart namespace sorting"
          hint="Prioritizes recently used favourites, then other favourites, recent namespaces, and the remaining namespaces."
          checked={settings.appearance.smartNamespaceSorting}
          onChange={(v) => setSettings((prev) => updateAppearance(prev, { smartNamespaceSorting: v }))}
        />
        <SettingRow
          label="Recent menu"
          hint="Shows a Recent section at the top of the side navigation with recently opened resource sections."
          checked={settings.appearance.recentMenuEnabled}
          onChange={(v) => setSettings((prev) => updateAppearance(prev, { recentMenuEnabled: v }))}
        />
        <SettingGrid>
          <SettingField
            label="Recent menu limit"
            hint="Maximum resource sections shown in the side navigation Recent section."
            type="number"
            min={1}
            max={20}
            value={settings.appearance.recentMenuLimit}
            onChange={(v) =>
              setSettings((prev) => updateAppearance(prev, { recentMenuLimit: Number(v) || 1 }))
            }
          />
        </SettingGrid>
      </SettingSection>

      <SettingSection title="Dashboard filters">
        <SettingRow
          label="Combined dashboard signal filters"
          hint="Allows multiple cluster dashboard signal chips to be selected at once and narrows the remaining chip choices to matching signals."
          checked={settings.appearance.dashboardCombinedSignalFilters}
          onChange={(v) => setSettings((prev) => updateAppearance(prev, { dashboardCombinedSignalFilters: v }))}
        />
        <SettingRow
          label="Dashboard favourite namespace filters"
          hint="Shows cluster dashboard signal filter chips for favourited namespaces in the active context."
          checked={settings.appearance.dashboardFavouriteNamespaceFilters}
          onChange={(v) => setSettings((prev) => updateAppearance(prev, { dashboardFavouriteNamespaceFilters: v }))}
        />
        <SettingRow
          label="Dashboard recent namespace filters"
          hint="Shows cluster dashboard signal filter chips for recently visited namespaces in the active context."
          checked={settings.appearance.dashboardRecentNamespaceFilters}
          onChange={(v) => setSettings((prev) => updateAppearance(prev, { dashboardRecentNamespaceFilters: v }))}
        />
      </SettingSection>

      <SettingSection title="Updates and privacy">
        <SettingRow
          label="Check for kview updates"
          checked={settings.appearance.releaseChecksEnabled}
          onChange={(v) => setSettings((prev) => updateAppearance(prev, { releaseChecksEnabled: v }))}
        />
        <SettingRow
          label="Share anonymous installation statistics"
          hint="Optional, off by default. While this tab is visible, sends the kview version and a random installation ID; Cloudflare infers country from the backend connection. No cluster data. Raw daily activity expires after 90 days; the pseudonymous ID registry and aggregate counts are retained indefinitely. Independent of update checks; consent stays in this browser and is not imported or exported. See Help → Settings for details."
          checked={statisticsEnabled}
          onChange={setStatisticsConsent}
        />
      </SettingSection>

      <SettingSection
        title="Performance Diagnostics"
        icon={<QueryStatsIcon fontSize="small" />}
        hint="Optional diagnostics for feedback builds. Long-task collection runs only while enabled; backend memory and goroutine data is captured only when requested."
      >
        <SettingRow
          label="Enable diagnostics"
          hint="Collects browser long-task samples while this browser profile is active."
          checked={settings.appearance.performanceDiagnosticsEnabled}
          onChange={(v) => setSettings((prev) => updateAppearance(prev, { performanceDiagnosticsEnabled: v }))}
        />
        <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
          <AppButton
            startIcon={<QueryStatsIcon />}
            disabled={!settings.appearance.performanceDiagnosticsEnabled || performanceSnapshotLoading}
            onClick={capturePerformanceSnapshot}
          >
            {performanceSnapshotLoading ? "Capturing..." : "Capture snapshot"}
          </AppButton>
          <AppButton
            startIcon={<ContentCopyIcon />}
            disabled={!performanceSnapshot}
            onClick={copyPerformanceSnapshot}
          >
            Copy JSON
          </AppButton>
        </Box>
        {performanceSnapshotError ? <Alert severity="warning">{performanceSnapshotError}</Alert> : null}
        {performanceSnapshot ? (
          <TextField
            value={performanceSnapshot}
            multiline
            minRows={8}
            maxRows={14}
            fullWidth
            size="small"
            slotProps={{ htmlInput: { readOnly: true } }}
          />
        ) : null}
      </SettingSection>
    </Box>
  );

  const renderProfileCard = (profile: OperatorProfileDefinition) => {
    const isActive = settings.operatorProfiles.activeProfileId === profile.id;
    return (
      <Box key={profile.id} sx={settingsItemCardSx}>
        <Box sx={{ display: "flex", alignItems: "flex-start", gap: 1, justifyContent: "space-between" }}>
          <Box sx={{ minWidth: 0 }}>
            <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, flexWrap: "wrap" }}>
              <SettingsItemHeader title={profile.name.trim() || profile.description.trim() || "Operator profile"} />
              {isActive ? <Chip size="small" label="Active" color="primary" variant="outlined" /> : null}
            </Box>
            {profile.description ? (
              <Typography variant="body2" color="text.secondary">
                {profile.description}
              </Typography>
            ) : null}
            <Typography variant="caption" color="text.secondary">
              Updated {profileTimestampLabel(profile.updatedAt)}
            </Typography>
          </Box>
          <Box sx={{ display: "flex", gap: 0.5, flexWrap: "wrap", justifyContent: "flex-end" }}>
            <AppButton
              size="small"
              disabled={isActive}
              onClick={() => setSettings((prev) => applyOperatorProfile(prev, profile.id))}
            >
              Apply
            </AppButton>
            <AppButton
              size="small"
              variant="outlined"
              onClick={() => setSettings((prev) => updateOperatorProfileSnapshot(prev, profile.id))}
            >
              Update
            </AppButton>
            <AppIconButton
              tooltip={`Delete ${profile.name}`}
              label={`Delete ${profile.name}`}
              intent="destructive"
              onClick={() => setSettings((prev) => removeOperatorProfile(prev, profile.id))}
            >
              <DeleteOutlineIcon fontSize="inherit" />
            </AppIconButton>
          </Box>
        </Box>
      </Box>
    );
  };

  const renderProfiles = () => {
    return (
      <Box sx={settingsStackSx}>
        <SettingSection
          title="Profiles"
          icon={<SettingsIcon name="profile" />}
          hint="Local operator profiles capture settings sections as named snapshots. Applying a profile is explicit and reversible by applying or updating another profile."
        >
          <AppButton intent="primary" sx={{ alignSelf: "flex-start" }} onClick={() => setCreating("profile")}>
            Create profile from current settings
          </AppButton>
          {settings.operatorProfiles.definitions.length > 0 ? (
            <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
              {settings.operatorProfiles.definitions.map(renderProfileCard)}
            </Box>
          ) : (
            <Alert severity="info">
              No profiles yet. Create one from the current settings, then apply it later when switching workflows.
            </Alert>
          )}
        </SettingSection>

      </Box>
    );
  };

  const renderKeyboard = () => (
    <SettingSection
      title="Keyboard"
      icon={<SettingsIcon name="keyboard" />}
      hint="Choose a preset and customize bindings for built-in and custom actions."
    >
      <KeyboardShortcutsEditor
        settings={settings.keyboard}
        dynamicActions={dynamicKeyboardActions}
        onChange={(keyboard) => setSettings((prev) => updateKeyboard(prev, keyboard))}
      />
    </SettingSection>
  );

  const renderRuleFields = (rule: SmartFilterRule, change: (patch: Partial<SmartFilterRule>) => void, errors?: FieldErrors<SmartFilterRule>) => {
    const error = errors ? errors.pattern : rulePatternError(rule);
    const resourceOptions = smartFilterResourceKeysForScope(rule.scope);
    return (
      <>
        <SettingRow
          label="Enabled"
          checked={rule.enabled}
          onChange={(v) => change({ enabled: v })}
        />
        <SettingGrid variant="auto">
          <SettingField label="Context scope">
            <DenseSelectField
              fullWidth
              value={rule.context || "__all"}
              onChange={(e) => change({ context: e.target.value === "__all" ? "" : e.target.value })}
            >
              <MenuItem value="__all">All contexts</MenuItem>
              {contextOptions.map((ctx) => (
                <MenuItem key={ctx} value={ctx}>
                  {ctx}
                </MenuItem>
              ))}
            </DenseSelectField>
          </SettingField>
          <SettingField label="Cluster scope">
            <DenseSelectField
              fullWidth
              value={rule.scope}
              onChange={(e) => {
                const scope = e.target.value as SettingsScopeMode;
                const allowed = new Set(smartFilterResourceKeysForScope(scope));
                change({
                  scope,
                  resources: rule.resources.filter((key) => allowed.has(key)),
                });
              }}
            >
              <MenuItem value="all">All</MenuItem>
              <MenuItem value="cluster">Cluster-scoped lists</MenuItem>
              <MenuItem value="namespace">Namespace-scoped lists</MenuItem>
            </DenseSelectField>
          </SettingField>
          <SettingField
            label="Namespace"
            hint={rule.scope === "namespace" ? "Leave as Any namespace for all namespace-scoped lists." : "Only used for namespace-scoped rules."}
          >
            <DenseSelectField
              fullWidth
              value={rule.namespace || "__any"}
              onChange={(e) => change({ namespace: e.target.value === "__any" ? "" : e.target.value })}
              disabled={rule.scope !== "namespace"}
            >
              <MenuItem value="__any">Any namespace</MenuItem>
              {namespaceOptions.map((ns) => (
                <MenuItem key={ns} value={ns}>
                  {ns}
                </MenuItem>
              ))}
            </DenseSelectField>
          </SettingField>
          <SettingField label="Resource scope">
            <DenseSelectField
              fullWidth
              value={rule.resourceScope}
              onChange={(e) => change({ resourceScope: e.target.value as SettingsResourceScopeMode })}
            >
              <MenuItem value="any">Any resource</MenuItem>
              <MenuItem value="selected">Selected resources</MenuItem>
            </DenseSelectField>
          </SettingField>
        </SettingGrid>
        {rule.resourceScope === "selected" ? (
          <Box sx={{ display: "flex", flexDirection: "column", gap: 0.25 }}>
            <SettingsMultiSelect<ListResourceKey>
              id={`resources-${rule.id}`}
              error={errors?.resources}
              label={(
                <Box component="span" sx={{ display: "inline-flex", alignItems: "center", gap: 0.5 }}>
                  Resources
                  <InfoHint title={smartFilterResourceHelperText(rule.scope)} />
                </Box>
              )}
              value={rule.resources}
              options={resourceMultiSelectOptions(resourceOptions)}
              onChange={(resources) => change({ resources })}
              emptyLabel="No resources selected"
            />
          </Box>
        ) : null}
        <Box sx={{ display: "grid", gap: 1, gridTemplateColumns: { xs: "1fr", md: "minmax(260px, 2fr) minmax(120px, 0.6fr) minmax(180px, 1fr)" } }}>
          <SettingField
            label="Regex match pattern"
            required
            value={rule.pattern}
            onChange={(v) => change({ pattern: v })}
            error={error ?? undefined}
            hint="Matched against the row name."
          />
          <SettingField
            label="Flags"
            value={rule.flags}
            onChange={(v) => change({ flags: sanitizeRegexFlags(v) })}
            hint="Allowed: d g i m s u v y"
          />
          <SettingField
            label="Display template"
            value={rule.display}
            onChange={(v) => change({ display: v })}
            hint="JavaScript replacement syntax, e.g. $1."
          />
        </Box>
      </>
    );
  };

  const renderResourceAutoTagRuleFields = (rule: ResourceAutoTagRuleDefinition, change: (patch: Partial<ResourceAutoTagRuleDefinition>) => void, errors?: FieldErrors<ResourceAutoTagRuleDefinition>) => {
    return (
      <>
        <SettingRow
          label="Enabled"
          checked={rule.enabled}
          onChange={(value) => change({ enabled: value })}
        />
        <SettingGrid variant="auto">
          <SettingField label="Tags">
            <SettingsMultiSelect<string>
              id={`auto-tag-tags-${rule.id}`}
              error={errors?.tagIds}
              label="Tags"
              value={rule.tagIds}
              options={settings.resourceTags.definitions.map((tag) => ({ value: tag.id, label: tag.name }))}
              onChange={(tagIds) => change({ tagIds })}
              emptyLabel="No tags selected"
            />
          </SettingField>
          <SettingField label="Context">
            <DenseSelectField
              value={rule.context || "__any"}
              onChange={(event) => change({ context: event.target.value === "__any" ? "" : event.target.value })}
              fullWidth
            >
              <MenuItem value="__any">Any context</MenuItem>
              {contextOptions.map((contextName) => <MenuItem key={contextName} value={contextName}>{contextName}</MenuItem>)}
            </DenseSelectField>
          </SettingField>
          <SettingField label="Resources">
            <SettingsMultiSelect<ListResourceKey>
              id={`auto-tag-resources-${rule.id}`}
              label="Resources"
              value={rule.resources}
              options={resourceMultiSelectOptions(resourceOptions)}
              onChange={(resources) => change({ resources })}
              emptyLabel="Any resource"
            />
          </SettingField>
          <SettingField label="Source">
            <DenseSelectField
              value={rule.source}
              onChange={(event) => change({
                source: event.target.value as ResourceAutoTagRuleDefinition["source"],
                key: event.target.value === "name" ? "" : rule.key,
              })}
              fullWidth
            >
              <MenuItem value="name">name</MenuItem>
              <MenuItem value="label">label</MenuItem>
              <MenuItem value="annotation">annotation</MenuItem>
            </DenseSelectField>
          </SettingField>
          <SettingField label="Key" error={errors?.key} value={rule.key} onChange={(value) => change({ key: value })} disabled={rule.source === "name"} />
          <SettingField label="Pattern" error={errors?.pattern} value={rule.pattern} onChange={(value) => change({ pattern: value })} />
          <SettingField label="Flags" value={rule.flags} onChange={(value) => change({ flags: sanitizeRegexFlags(value) })} />
        </SettingGrid>
      </>
    );
  };

  const renderMacroDefinitionFields = (definition: ResourceMacroDefinition, change: (patch: Partial<ResourceMacroDefinition>) => void, errors?: FieldErrors<ResourceMacroDefinition>) => {
    return (
      <>
        <SettingRow
          label="Enabled"
          checked={definition.enabled}
          onChange={(v) => change({ enabled: v })}
        />
        <SettingGrid variant="auto">
          <SettingField label="Macro" error={errors?.macroName} value={definition.macroName} onChange={(value) => change({ macroName: value.replace(/^\$/, "").toUpperCase() })} />
          <SettingField label="Value" error={errors?.value} value={definition.value} onChange={(value) => change({ value })} />
          <SettingField label="Scope">
            <DenseSelectField value={definition.scope.scope} onChange={(event) => change({ scope: { ...definition.scope, scope: event.target.value as ResourceMacroDefinition["scope"]["scope"] } })} fullWidth>
              {["global", "context", "namespace", "node", "resource"].map((scope) => <MenuItem key={scope} value={scope}>{scope}</MenuItem>)}
            </DenseSelectField>
          </SettingField>
          {definition.scope.scope !== "global" ? (
            <SettingField label="Context">
              <DenseSelectField value={definition.scope.context} onChange={(event) => change({ scope: { ...definition.scope, context: event.target.value } })} fullWidth>
                <MenuItem value="">Any context</MenuItem>
                {macroContextOptions.map((contextName) => <MenuItem key={contextName} value={contextName}>{contextName}</MenuItem>)}
              </DenseSelectField>
            </SettingField>
          ) : null}
          {definition.scope.scope === "namespace" || definition.scope.scope === "resource" ? (
            <SettingField label="Namespace">
              <DenseSelectField value={definition.scope.namespace} onChange={(event) => change({ scope: { ...definition.scope, namespace: event.target.value } })} fullWidth>
                <MenuItem value="">Any namespace</MenuItem>
                {macroNamespaceOptions.map((namespaceName) => <MenuItem key={namespaceName} value={namespaceName}>{namespaceName}</MenuItem>)}
              </DenseSelectField>
            </SettingField>
          ) : null}
          {definition.scope.scope === "node" ? (
            <SettingField label="Node" value={definition.scope.node} onChange={(value) => change({ scope: { ...definition.scope, node: value } })} placeholder="Any node" />
          ) : null}
          {definition.scope.scope === "resource" ? (
            <>
              <SettingField label="Resource">
                <DenseSelectField value={definition.scope.resource} onChange={(event) => change({ scope: { ...definition.scope, resource: event.target.value as ListResourceKey | "" } })} fullWidth>
                  <MenuItem value="">Any resource type</MenuItem>
                  {resourceOptions.map((resource) => <MenuItem key={resource} value={resource}>{getResourceLabel(resource)}</MenuItem>)}
                </DenseSelectField>
              </SettingField>
              <SettingField label="Name" value={definition.scope.name} onChange={(value) => change({ scope: { ...definition.scope, name: value } })} placeholder="Any resource name" />
            </>
          ) : null}
        </SettingGrid>
      </>
    );
  };

  const renderMacroExtractorFields = (extractor: ResourceMacroExtractorDefinition, change: (patch: Partial<ResourceMacroExtractorDefinition>) => void, errors?: FieldErrors<ResourceMacroExtractorDefinition>) => {
    return (
      <>
        <SettingRow label="Enabled" checked={extractor.enabled} onChange={(v) => change({ enabled: v })} />
        <SettingGrid variant="auto">
          <SettingField label="Macro" error={errors?.macroName} value={extractor.macroName} onChange={(value) => change({ macroName: value.replace(/^\$/, "").toUpperCase() })} />
          <SettingField label="Resources">
            <SettingsMultiSelect<ListResourceKey>
              id={`macro-extractor-resources-${extractor.id}`}
              label="Resources"
              value={extractor.resources}
              options={resourceMultiSelectOptions(resourceOptions)}
              onChange={(resources) => change({ resources })}
              emptyLabel="Any resource"
            />
          </SettingField>
          <SettingField label="Source">
            <DenseSelectField value={extractor.source} onChange={(event) => change({ source: event.target.value as ResourceMacroExtractorDefinition["source"] })} fullWidth>
              {["name", "label", "annotation"].map((source) => <MenuItem key={source} value={source}>{source}</MenuItem>)}
            </DenseSelectField>
          </SettingField>
          <SettingField label="Key" error={errors?.key} value={extractor.key} onChange={(value) => change({ key: value })} disabled={extractor.source === "name"} />
          <SettingField label="Pattern" error={errors?.pattern} value={extractor.pattern} onChange={(value) => change({ pattern: value })} />
          <SettingField label="Flags" value={extractor.flags} onChange={(value) => change({ flags: sanitizeRegexFlags(value) })} />
          <SettingField label="Value template" error={errors?.valueTemplate} value={extractor.valueTemplate} onChange={(value) => change({ valueTemplate: value })} />
          <SettingField label="Transform">
            <DenseSelectField value={extractor.transform} onChange={(event) => change({ transform: event.target.value as ResourceMacroExtractorDefinition["transform"] })} fullWidth>
              <MenuItem value="none">None</MenuItem>
              <MenuItem value="uppercase">Uppercase</MenuItem>
              <MenuItem value="lowercase">Lowercase</MenuItem>
              <MenuItem value="ucfirst">Uppercase first letter</MenuItem>
            </DenseSelectField>
          </SettingField>
        </SettingGrid>
      </>
    );
  };

  const renderDynamicLinkFields = (link: DynamicLinkDefinition, change: (patch: Partial<DynamicLinkDefinition>) => void, errors?: FieldErrors<DynamicLinkDefinition>) => {
    return (
      <>
        <SettingRow label="Enabled" checked={link.enabled} onChange={(v) => change({ enabled: v })} />
        <SettingGrid variant="auto">
          <SettingField label="Label" error={errors?.label} value={link.label} onChange={(value) => change({ label: value })} />
          <SettingField label="URL template" error={errors?.urlTemplate} value={link.urlTemplate} onChange={(value) => change({ urlTemplate: value })} />
        </SettingGrid>
      </>
    );
  };

  const renderRule = (rule: SmartFilterRule, index: number) => {
    return (
      <SettingsSortCard key={rule.id} listId="smartFilters.rules" itemId={rule.id} sx={settingsItemCardSx}>
        <EditableHeader title={[rule.pattern, rule.display].filter(Boolean).join(" → ") || `${rule.scope} resources`}
          listId="smartFilters.rules" itemId={rule.id} items={settings.smartFilters.rules}
          onMove={(from, to) => setSettings(prev => updateSmartFilters(prev, { rules: moveItemById(prev.smartFilters.rules, from, to) }))}
          onRemove={() => setSettings(prev => updateSmartFilters(prev, { rules: prev.smartFilters.rules.filter(item => item.id !== rule.id) }))}
        />
        {renderRuleFields(rule, (patch) => setRule(index, patch))}
      </SettingsSortCard>
    );
  };

  const renderSmartFilters = () => (
    <SettingSection
      title="Smart Filters"
      icon={<SettingsIcon name="smartFilters" />}
      hint="Rules are evaluated in order; each row stops at the first matching rule. Current quick filter chips are generated from these rules when smart filters are enabled."
      actions={
        <AppButton
          intent="primary"
          onClick={() => setCreating("smartRule")}
        >
          Add rule
        </AppButton>
      }
    >
      <SettingRow
        label="Enable smart filters"
        checked={settings.appearance.smartFiltersEnabled}
        onChange={(v) => setSettings((prev) => updateAppearance(prev, { smartFiltersEnabled: v }))}
      />
      <Box sx={{ maxWidth: 240 }}>
        <SettingField
          label="Minimum rows per chip"
          type="number"
          value={settings.smartFilters.minCount}
          onChange={(v) =>
            setSettings((prev) =>
              updateSmartFilters(prev, {
                minCount: Math.max(1, Math.min(50, Math.round(Number(v) || 1))),
              }),
            )
          }
          hint="Range: 1-50"
          min={1}
          max={50}
        />
      </Box>
      <SettingsSortList>
        {settings.smartFilters.rules.map(renderRule)}
      </SettingsSortList>
    </SettingSection>
  );

  const setResourceTag = (index: number, patch: Partial<ResourceTagDefinition>) => {
    setSettings((prev) => {
      const definitions = prev.resourceTags.definitions.map((definition, i) =>
        i === index ? { ...definition, ...patch } : definition,
      );
      return updateResourceTags(prev, { definitions });
    });
  };

  const setResourceAutoTagRule = (index: number, patch: Partial<ResourceAutoTagRuleDefinition>) => {
    setSettings((prev) => {
      const autoTagRules = prev.resourceTags.autoTagRules.map((rule, i) =>
        i === index ? { ...rule, ...patch } : rule,
      );
      return updateResourceTags(prev, { autoTagRules });
    });
  };

  const removeResourceTag = (id: string) => {
    setSettings((prev) => {
      const removed = prev.resourceTags.definitions.find(tag => tag.id === id);
      if (!removed) return prev;
      const definitions = prev.resourceTags.definitions.filter(tag => tag.id !== id);
      const assignments = Object.fromEntries(
        Object.entries(prev.resourceTags.assignments)
          .map(([key, tagIds]) => [key, tagIds.filter((id) => id !== removed.id)] as const)
          .filter(([, tagIds]) => tagIds.length > 0),
      );
      const autoTagRules = prev.resourceTags.autoTagRules
        .map((rule) => ({
          ...rule,
          tagIds: rule.tagIds.filter((id) => id !== removed.id),
        }))
        .filter((rule) => rule.tagIds.length > 0);
      return updateResourceTags(prev, { definitions, assignments, autoTagRules });
    });
  };

  const resourceTagAssignmentCount = (tagId: string): number =>
    Object.values(settings.resourceTags.assignments).filter((tagIds) => tagIds.includes(tagId)).length;

  const renderResourceTags = () => (
    <SettingSection
      title="Resource Tags"
      icon={<SettingsIcon name="resourceTags" />}
      hint="Personal tags are stored in kview settings and never written to Kubernetes resources."
      actions={
        <AppButton
          intent="primary"
          onClick={() => setCreating(resourceTagsTab === "auto" ? "tagRule" : "tag")}
          disabled={resourceTagsTab === "auto" && settings.resourceTags.definitions.length === 0}
        >
          {resourceTagsTab === "auto" ? "Add rule" : "Add tag"}
        </AppButton>
      }
    >
      <SettingRow
        label="Enable resource tags"
        hint="Shows tag columns in resource lists and tag controls in supported drawer headers."
        checked={settings.resourceTags.enabled}
        onChange={(v) => setSettings((prev) => updateResourceTags(prev, { enabled: v }))}
      />
      <SettingRow
        label="Inherit namespace tags"
        hint="Namespace-scoped resources automatically show tags assigned to their namespace."
        checked={settings.resourceTags.inheritNamespaceTags}
        onChange={(v) => setSettings((prev) => updateResourceTags(prev, { inheritNamespaceTags: v }))}
      />
      <SettingRow
        label="Show tag quick filters"
        hint="Adds tag chips to resource list quick filters when Resource Tags and Smart Filters are enabled."
        checked={settings.resourceTags.quickFiltersEnabled}
        onChange={(v) => setSettings((prev) => updateResourceTags(prev, { quickFiltersEnabled: v }))}
      />
      <SettingRow
        label="Cleanup missing resource assignments"
        hint="When an authoritative fresh resource list confirms a non-namespace resource is gone, direct tag assignments in that visible scope are removed."
        checked={settings.resourceTags.cleanupMissingAssignments}
        onChange={(v) => setSettings((prev) => updateResourceTags(prev, { cleanupMissingAssignments: v }))}
      />
      <Tabs
        value={resourceTagsTab}
        onChange={(_, value) => setResourceTagsTab(value)}
        {...overflowOnlyTabsProps}
        sx={settingsTabsSx}
      >
        {resourceTagsTabs.map((item) => (
          <Tab
            key={item.value}
            value={item.value}
            icon={<SettingsIcon name={item.icon} size={16} />}
            iconPosition="start"
            label={item.label}
          />
        ))}
      </Tabs>
      {resourceTagsTab === "manual" ? (
        <>
      {settings.resourceTags.definitions.length === 0 ? (
        <Alert severity="info" variant="outlined">
          Define at least one tag to start tagging resources.
        </Alert>
      ) : null}
      <SettingsSortList>
        {settings.resourceTags.definitions.map((tag, index) => (
          <SettingsSortCard key={tag.id} listId="resourceTags.definitions" itemId={tag.id} sx={{ ...settingsItemCardSx, p: 1, gap: 0.5 }}>
            <EditableHeader title={tag.name.trim() || `Tag · ${tag.color}`}
              listId="resourceTags.definitions" itemId={tag.id} items={settings.resourceTags.definitions}
              onMove={(from, to) => setSettings(prev => updateResourceTags(prev, { definitions: moveItemById(prev.resourceTags.definitions, from, to) }))}
              onRemove={() => removeResourceTag(tag.id)}
            />
            <Box
              sx={{
                display: "grid",
                gridTemplateColumns: "auto minmax(160px, 1fr)",
                alignItems: "center",
                gap: 0.75,
              }}
            >
              <ResourceTagColorPicker
                color={tag.color}
                definitions={settings.resourceTags.definitions}
                index={index}
                onChange={(color) => setResourceTag(index, { color })}
                compact
              />
              <TextField
                size="small"
                value={tag.name}
                onChange={(event) => setResourceTag(index, { name: event.target.value.slice(0, 32) })}
                placeholder="Tag name"
                fullWidth
                slotProps={{ htmlInput: { "aria-label": `Tag ${index + 1} name` } }}
              />
            </Box>
            <Typography variant="caption" color="text.secondary" sx={{ pl: 5 }}>
              {resourceTagAssignmentCount(tag.id)} direct resource assignment{resourceTagAssignmentCount(tag.id) === 1 ? "" : "s"}
            </Typography>
          </SettingsSortCard>
        ))}
      </SettingsSortList>
        </>
      ) : null}
      {resourceTagsTab === "auto" ? (
        <>
          {settings.resourceTags.definitions.length === 0 ? (
            <Alert severity="info" variant="outlined">
              Create at least one tag before adding auto-tagging rules.
            </Alert>
          ) : null}
          {settings.resourceTags.autoTagRules.length === 0 ? (
            <Alert severity="info" variant="outlined">
              Add rules to assign existing tags from resource names, labels, or annotations.
            </Alert>
          ) : null}
          <SettingsSortList>
            {settings.resourceTags.autoTagRules.map((rule, index) => (
              <SettingsSortCard key={rule.id} listId="resourceTags.autoTagRules" itemId={rule.id} sx={settingsItemCardSx}>
                <EditableHeader title={[rule.tagIds.map(id => settings.resourceTags.definitions.find(tag => tag.id === id)?.name || id).join(", "), [rule.source, rule.key].filter(Boolean).join(":"), rule.pattern].filter(Boolean).join(" · ")}
                  listId="resourceTags.autoTagRules" itemId={rule.id} items={settings.resourceTags.autoTagRules}
                  onMove={(from, to) => setSettings(prev => updateResourceTags(prev, { autoTagRules: moveItemById(prev.resourceTags.autoTagRules, from, to) }))}
                  onRemove={() => setSettings(prev => updateResourceTags(prev, { autoTagRules: prev.resourceTags.autoTagRules.filter(item => item.id !== rule.id) }))}
                />
                {renderResourceAutoTagRuleFields(rule, (patch) => setResourceAutoTagRule(index, patch))}
              </SettingsSortCard>
            ))}
          </SettingsSortList>
        </>
      ) : null}
    </SettingSection>
  );

  const setMacroDefinition = (index: number, patch: Partial<ResourceMacroDefinition>) => {
    setSettings((prev) => {
      const definitions = prev.resourceMacros.definitions.map((definition, i) =>
        i === index ? { ...definition, ...patch } : definition,
      );
      return updateResourceMacros(prev, { definitions });
    });
  };

  const setMacroExtractor = (index: number, patch: Partial<ResourceMacroExtractorDefinition>) => {
    setSettings((prev) => {
      const extractors = prev.resourceMacros.extractors.map((extractor, i) =>
        i === index ? { ...extractor, ...patch } : extractor,
      );
      return updateResourceMacros(prev, { extractors });
    });
  };

  const setDynamicLink = (index: number, patch: Partial<DynamicLinkDefinition>) => {
    setSettings((prev) => {
      const definitions = prev.dynamicLinks.definitions.map((definition, i) =>
        i === index ? { ...definition, ...patch } : definition,
      );
      return updateDynamicLinks(prev, { definitions });
    });
  };
  const macroContextOptions = useMemo(() => selectValues(activeContext, contexts.map((ctx) => ctx.name)), [activeContext, contexts]);
  const macroNamespaceOptions = useMemo(() => selectValues(activeNamespace, namespaces), [activeNamespace, namespaces]);
  const resourceOptions = useMemo(() => smartFilterResourceKeysForScope("all"), []);

  const renderLinksMacros = () => (
    <SettingSection
      title="Links & Macros"
      icon={<SettingsIcon name="linksMacros" />}
      hint="Resource macros and dynamic links are local settings. They are resolved in resource drawers from names, labels, annotations, and scoped manual values."
    >
      <SettingRow
        label="Enable resource macros"
        hint="Allows manual and extracted macros to be resolved for resource drawers."
        checked={settings.resourceMacros.enabled}
        onChange={(v) => setSettings((prev) => updateResourceMacros(prev, { enabled: v }))}
      />
      <SettingRow
        label="Enable dynamic links"
        hint="Shows resolved external links in supported resource drawer headers."
        checked={settings.dynamicLinks.enabled}
        onChange={(v) => setSettings((prev) => updateDynamicLinks(prev, { enabled: v }))}
      />
      <Tabs
        value={linksMacrosTab}
        onChange={(_, value) => setLinksMacrosTab(value)}
        {...overflowOnlyTabsProps}
        sx={settingsTabsSx}
      >
        {linksMacrosTabs.map((item) => (
          <Tab
            key={item.value}
            value={item.value}
            icon={<SettingsIcon name={item.icon} size={16} />}
            iconPosition="start"
            label={item.label}
          />
        ))}
      </Tabs>
      {linksMacrosTab === "manual" ? (
        <>
          <Box sx={{ ...settingsSubsectionHeaderSx, justifyContent: "flex-end" }}>
            <AppButton intent="primary" onClick={() => setCreating("macro")}>
              Add macro
            </AppButton>
          </Box>
        {settings.resourceMacros.definitions.length === 0 ? (
          <Alert severity="info" variant="outlined">Define shared values such as JIRA_URL or GITLAB_URL.</Alert>
        ) : null}
        <SettingsSortList>
          {settings.resourceMacros.definitions.map((definition, index) => (
            <SettingsSortCard key={definition.id} listId="resourceMacros.definitions" itemId={definition.id} sx={settingsItemCardSx}>
              <EditableHeader title={definition.macroName.trim() ? `$${definition.macroName}` : `${definition.scope.scope} macro`}
                listId="resourceMacros.definitions" itemId={definition.id} items={settings.resourceMacros.definitions}
                onMove={(from, to) => setSettings(prev => updateResourceMacros(prev, { definitions: moveItemById(prev.resourceMacros.definitions, from, to) }))}
                onRemove={() => setSettings(prev => updateResourceMacros(prev, { definitions: prev.resourceMacros.definitions.filter(item => item.id !== definition.id) }))}
              />
              {renderMacroDefinitionFields(definition, (patch) => setMacroDefinition(index, patch))}
            </SettingsSortCard>
          ))}
        </SettingsSortList>
        </>
      ) : null}

      {linksMacrosTab === "extractors" ? (
        <>
          <Box sx={{ ...settingsSubsectionHeaderSx, justifyContent: "flex-end" }}>
            <AppButton intent="primary" onClick={() => setCreating("extractor")}>Add extractor</AppButton>
          </Box>
        {settings.resourceMacros.extractors.length === 0 ? (
          <Alert severity="info" variant="outlined">Add an extractor to derive macros from names, labels, or annotations.</Alert>
        ) : null}
        <SettingsSortList>
          {settings.resourceMacros.extractors.map((extractor, index) => (
            <SettingsSortCard key={extractor.id} listId="resourceMacros.extractors" itemId={extractor.id} sx={settingsItemCardSx}>
              <EditableHeader title={extractor.macroName.trim() ? `$${extractor.macroName}` : [extractor.source, extractor.key, extractor.pattern].filter(Boolean).join(" · ")}
                listId="resourceMacros.extractors" itemId={extractor.id} items={settings.resourceMacros.extractors}
                onMove={(from, to) => setSettings(prev => updateResourceMacros(prev, { extractors: moveItemById(prev.resourceMacros.extractors, from, to) }))}
                onRemove={() => setSettings(prev => updateResourceMacros(prev, { extractors: prev.resourceMacros.extractors.filter(item => item.id !== extractor.id) }))}
              />
              {renderMacroExtractorFields(extractor, (patch) => setMacroExtractor(index, patch))}
            </SettingsSortCard>
          ))}
        </SettingsSortList>
        </>
      ) : null}

      {linksMacrosTab === "links" ? (
        <>
          <Box sx={{ ...settingsSubsectionHeaderSx, justifyContent: "flex-end" }}>
            <AppButton intent="primary" onClick={() => setCreating("link")}>Add link</AppButton>
          </Box>
        {settings.dynamicLinks.definitions.length === 0 ? (
          <Alert severity="info" variant="outlined">Add a link template such as $GITLAB_URL/$GITLAB_PROJECT.</Alert>
        ) : null}
        <SettingsSortList>
          {settings.dynamicLinks.definitions.map((link, index) => (
            <SettingsSortCard key={link.id} listId="dynamicLinks.definitions" itemId={link.id} sx={settingsItemCardSx}>
              <EditableHeader title={link.label.trim() || link.urlTemplate.trim() || "Dynamic link"}
                listId="dynamicLinks.definitions" itemId={link.id} items={settings.dynamicLinks.definitions}
                onMove={(from, to) => setSettings(prev => updateDynamicLinks(prev, { definitions: moveItemById(prev.dynamicLinks.definitions, from, to) }))}
                onRemove={() => setSettings(prev => updateDynamicLinks(prev, { definitions: prev.dynamicLinks.definitions.filter(item => item.id !== link.id) }))}
              />
              {renderDynamicLinkFields(link, (patch) => setDynamicLink(index, patch))}
            </SettingsSortCard>
          ))}
        </SettingsSortList>
        </>
      ) : null}
    </SettingSection>
  );

  const renderCreationDialog = () => {
    const cancel = () => setCreating(null);
    switch (creating) {
      case "profile":
        return <EntryForm title="Add profile" initial={() => ({ name: "", description: "" })} cancel={cancel}
          fields={(profile, change, errors) => <>
            <SettingField label="Profile name" error={errors.name} value={profile.name} onChange={(name) => change({ name })} />
            <SettingField label="Description" value={profile.description} onChange={(description) => change({ description })} />
          </>}
          validate={(profile) => ({ name: requiredError(profile.name) })}
          commit={(profile) => setSettings((prev) => addOperatorProfile(prev, profile))} />;
      case "smartRule":
        return <EntryForm title="Add smart filter rule" initial={newSmartFilterRule} fields={renderRuleFields} cancel={cancel}
          validate={(rule) => ({ pattern: creationPatternError(rule), resources: rule.resourceScope === "selected" && !rule.resources.length ? "Required" : undefined })}
          commit={(rule) => setSettings((prev) => updateSmartFilters(prev, { rules: [...prev.smartFilters.rules, rule] }))} />;
      case "tag":
        return <EntryForm title="Add tag" initial={() => newResourceTagDefinition(settings.resourceTags.definitions.map((tag) => tag.color))} cancel={cancel}
          fields={(tag, change, errors) => <>
            <SettingField label="Tag name" error={errors.name} value={tag.name} onChange={(name) => change({ name: name.slice(0, 32) })} />
            <ResourceTagColorPicker color={tag.color} definitions={settings.resourceTags.definitions} index={settings.resourceTags.definitions.length} onChange={(color) => change({ color })} />
          </>}
          validate={(tag) => ({ name: requiredError(tag.name) })}
          commit={(tag) => setSettings((prev) => updateResourceTags(prev, { definitions: [...prev.resourceTags.definitions, { ...tag, name: tag.name.trim() }] }))} />;
      case "tagRule":
        return <EntryForm title="Add auto-tagging rule" initial={newResourceAutoTagRule} fields={renderResourceAutoTagRuleFields} cancel={cancel}
          validate={(rule) => ({ ...sourceErrors(rule), tagIds: rule.tagIds.some((id) => settings.resourceTags.definitions.some((tag) => tag.id === id)) ? undefined : "Required" })}
          commit={(rule) => setSettings((prev) => updateResourceTags(prev, { autoTagRules: [...prev.resourceTags.autoTagRules, rule] }))} />;
      case "macro":
        return <EntryForm title="Add macro" initial={newResourceMacroDefinition} fields={renderMacroDefinitionFields} cancel={cancel}
          validate={(macro) => ({ macroName: macroNameError(macro.macroName), value: requiredError(macro.value) })}
          commit={(macro) => setSettings((prev) => updateResourceMacros(prev, { definitions: [...prev.resourceMacros.definitions, macro] }))} />;
      case "extractor":
        return <EntryForm title="Add extractor" initial={newResourceMacroExtractor} fields={renderMacroExtractorFields} cancel={cancel}
          validate={(rule) => ({ ...sourceErrors(rule), macroName: macroNameError(rule.macroName), valueTemplate: requiredError(rule.valueTemplate) })}
          commit={(rule) => setSettings((prev) => updateResourceMacros(prev, { extractors: [...prev.resourceMacros.extractors, rule] }))} />;
      case "link":
        return <EntryForm title="Add link" initial={newDynamicLinkDefinition} fields={renderDynamicLinkFields} cancel={cancel}
          validate={(link) => ({ label: requiredError(link.label), urlTemplate: linkTemplateError(link.urlTemplate) })}
          commit={(link) => setSettings((prev) => updateDynamicLinks(prev, { definitions: [...prev.dynamicLinks.definitions, link] }))} />;
      default:
        return null;
    }
  };

  const currentContextOverride = settings.dataplane.contextOverrides[activeContext.trim()] || {};
  const isContextEditing = dataplaneEditScope === "context" && Boolean(activeContext.trim());
  const getOverrideAtPath = (path: string[]): unknown => {
    let cursor: unknown = currentContextOverride;
    for (const key of path) {
      if (!isPlainObject(cursor) || !(key in cursor)) return undefined;
      cursor = (cursor as Record<string, unknown>)[key];
    }
    return cursor;
  };
  const hasOverrideAtPath = (path: string[]): boolean => getOverrideAtPath(path) !== undefined;
  const resetOverridePath = (path: string[]) => {
    if (!isContextEditing) return;
    setSettings((prev) => resetDataplaneOverridePath(prev, activeContext, path));
  };
  const resetOverrideSection = (sectionKey: keyof DataplaneContextOverrideSettings) => resetOverridePath([sectionKey]);


  const renderDataplane = () => {
    const contextName = activeContext.trim();
    const activeContextOverride = contextName ? (settings.dataplane.contextOverrides[contextName] || {}) : {};
    const contextSignals = activeContextOverride.signals?.overrides || {};
    const dp = dataplaneEditScope === "context"
      ? dataplaneSettingsForContext(settings.dataplane, contextName)
      : settings.dataplane.global;
    const ne = dp.namespaceEnrichment;
    const sweep = ne.sweep;
    const allContext = dp.allContextEnrichment;
    const signalDefaults = defaultDataplaneSettings().signals;
    const signalDetectors = {
      pod_restarts: {
        ...signalDefaults.detectors.pod_restarts,
        ...(dp.signals.detectors?.pod_restarts || {}),
      },
      container_near_limit: {
        ...signalDefaults.detectors.container_near_limit,
        ...(dp.signals.detectors?.container_near_limit || {}),
      },
      node_resource_pressure: {
        ...signalDefaults.detectors.node_resource_pressure,
        ...(dp.signals.detectors?.node_resource_pressure || {}),
      },
      resource_quota_pressure: {
        ...signalDefaults.detectors.resource_quota_pressure,
        ...(dp.signals.detectors?.resource_quota_pressure || {}),
      },
    };
    const profileLabel = dataplaneProfileLabel(dp.profile);
    const profileEnrichmentText = dataplaneProfileEnrichmentText(dp.profile);
    const estimatedSweepHours = sweep.maxNamespacesPerHour > 0 && namespaces.length > 0
      ? Math.ceil(namespaces.length / sweep.maxNamespacesPerHour)
      : 0;
    const activeContextSignalOverrides = contextSignals;
    const signalThresholdPaths = (signalType: string): string[][] => {
      switch (signalType) {
        case "pod_restarts":
          return [["signals", "detectors", "pod_restarts", "restartCount"]];
        case "container_near_limit":
          return [["signals", "detectors", "container_near_limit", "percent"]];
        case "node_resource_pressure":
          return [["signals", "detectors", "node_resource_pressure", "percent"]];
        case "resource_quota_pressure":
          return [
            ["signals", "detectors", "resource_quota_pressure", "warnPercent"],
            ["signals", "detectors", "resource_quota_pressure", "criticalPercent"],
          ];
        case "long_running_job":
          return [["signals", "longRunningJobSec"]];
        case "cronjob_no_recent_success":
          return [["signals", "cronJobNoRecentSuccessSec"]];
        case "stale_transitional_helm_release":
          return [["signals", "staleHelmReleaseSec"]];
        case "potentially_unused_pvc":
        case "potentially_unused_serviceaccount":
          return [["signals", "unusedResourceAgeSec"]];
        case "pod_young_frequent_restarts":
          return [["signals", "podYoungRestartWindowSec"]];
        case "deployment_unavailable":
          return [["signals", "deploymentUnavailableSec"]];
        default:
          return [];
      }
    };
    const signalThresholdCustomized = (signalType: string): boolean => {
      if (dataplaneEditScope === "context" && isContextEditing) {
        return signalThresholdPaths(signalType).some((path) => hasOverrideAtPath(path));
      }
      switch (signalType) {
        case "pod_restarts":
          return signalDetectors.pod_restarts.restartCount !== signalDefaults.detectors.pod_restarts.restartCount;
        case "container_near_limit":
          return signalDetectors.container_near_limit.percent !== signalDefaults.detectors.container_near_limit.percent;
        case "node_resource_pressure":
          return signalDetectors.node_resource_pressure.percent !== signalDefaults.detectors.node_resource_pressure.percent;
        case "resource_quota_pressure":
          return signalDetectors.resource_quota_pressure.warnPercent !== signalDefaults.detectors.resource_quota_pressure.warnPercent ||
            signalDetectors.resource_quota_pressure.criticalPercent !== signalDefaults.detectors.resource_quota_pressure.criticalPercent;
        case "long_running_job":
          return dp.signals.longRunningJobSec !== signalDefaults.longRunningJobSec;
        case "cronjob_no_recent_success":
          return dp.signals.cronJobNoRecentSuccessSec !== signalDefaults.cronJobNoRecentSuccessSec;
        case "stale_transitional_helm_release":
          return dp.signals.staleHelmReleaseSec !== signalDefaults.staleHelmReleaseSec;
        case "potentially_unused_pvc":
        case "potentially_unused_serviceaccount":
          return dp.signals.unusedResourceAgeSec !== signalDefaults.unusedResourceAgeSec;
        case "pod_young_frequent_restarts":
          return dp.signals.podYoungRestartWindowSec !== signalDefaults.podYoungRestartWindowSec;
        case "deployment_unavailable":
          return dp.signals.deploymentUnavailableSec !== signalDefaults.deploymentUnavailableSec;
        default:
          return false;
      }
    };
    const resetSignalCard = (signalType: string) => {
      if (dataplaneEditScope === "context") {
        resetSignalOverride(signalType, "context");
        signalThresholdPaths(signalType).forEach((path) => resetOverridePath(path));
        return;
      }
      resetSignalOverride(signalType, "global");
      switch (signalType) {
        case "pod_restarts":
          setDataplaneSignals({ detectors: { ...signalDetectors, pod_restarts: { ...signalDefaults.detectors.pod_restarts } } });
          break;
        case "container_near_limit":
          setDataplaneSignals({ detectors: { ...signalDetectors, container_near_limit: { ...signalDefaults.detectors.container_near_limit } } });
          break;
        case "node_resource_pressure":
          setDataplaneSignals({ detectors: { ...signalDetectors, node_resource_pressure: { ...signalDefaults.detectors.node_resource_pressure } } });
          break;
        case "resource_quota_pressure":
          setDataplaneSignals({ detectors: { ...signalDetectors, resource_quota_pressure: { ...signalDefaults.detectors.resource_quota_pressure } } });
          break;
        case "long_running_job":
          setDataplaneSignals({ longRunningJobSec: signalDefaults.longRunningJobSec });
          break;
        case "cronjob_no_recent_success":
          setDataplaneSignals({ cronJobNoRecentSuccessSec: signalDefaults.cronJobNoRecentSuccessSec });
          break;
        case "stale_transitional_helm_release":
          setDataplaneSignals({ staleHelmReleaseSec: signalDefaults.staleHelmReleaseSec });
          break;
        case "potentially_unused_pvc":
        case "potentially_unused_serviceaccount":
          setDataplaneSignals({ unusedResourceAgeSec: signalDefaults.unusedResourceAgeSec });
          break;
        case "pod_young_frequent_restarts":
          setDataplaneSignals({ podYoungRestartWindowSec: signalDefaults.podYoungRestartWindowSec });
          break;
        case "deployment_unavailable":
          setDataplaneSignals({ deploymentUnavailableSec: signalDefaults.deploymentUnavailableSec });
          break;
        default:
          break;
      }
    };
    const signalPriorityFor = (item: DataplaneSignalCatalogItem): number => {
      const globalOverride = settings.dataplane.global.signals.overrides[item.type] || {};
      const contextOverride = activeContextSignalOverrides[item.type] || {};
      if (dataplaneEditScope === "context") {
        return contextOverride.priority ?? globalOverride.priority ?? item.defaultPriority;
      }
      return globalOverride.priority ?? item.defaultPriority;
    };
    const signalListId = JSON.stringify(["signal-priority", dataplaneEditScope, activeContext]);
    const orderedSignalCatalog = [...signalCatalog].sort((a, b) => {
      const priorityDelta = signalPriorityFor(a) - signalPriorityFor(b);
      if (priorityDelta !== 0) return priorityDelta;
      return a.label.localeCompare(b.label);
    });
    const filteredSignalCatalog = orderedSignalCatalog.filter((item) => {
      const q = signalCatalogQuery.trim().toLowerCase();
      if (!q) return true;
      return [
        item.type,
        item.label,
        item.defaultSeverity,
        item.effectiveSeverity,
        item.likelyCause,
        item.suggestedAction,
      ].some((value) => String(value || "").toLowerCase().includes(q));
    });
    const gbl = settings.dataplane.global;
    const getGblAt = (path: string[]): unknown => {
      let cur: unknown = gbl;
      for (const key of path) {
        if (!isPlainObject(cur) || !(key in (cur as Record<string, unknown>))) return undefined;
        cur = (cur as Record<string, unknown>)[key];
      }
      return cur;
    };
    const os = (path: string[]): "inherited" | "overridden" | undefined =>
      isContextEditing ? (hasOverrideAtPath(path) ? "overridden" : "inherited") : undefined;
    // numChange: for fields that don't track a global path (signal thresholds)
    const numChange = (fn: (n: number) => void) => (v: string) => fn(Math.round(Number(v) || 0));
    // autoNum / autoToggle: like numChange/direct but auto-clear the override when value matches global
    const autoNum = (fn: (n: number) => void, path: string[]) => (v: string) => {
      const n = Math.round(Number(v) || 0);
      fn(n);
      if (isContextEditing && n === getGblAt(path)) resetOverridePath(path);
    };
    const autoToggle = (fn: (v: boolean) => void, path: string[]) => (v: boolean) => {
      fn(v);
      if (isContextEditing && v === getGblAt(path)) resetOverridePath(path);
    };
    const editedGlobalSignalOverride: SignalOverride = signalExclusionsEditor
      ? (settings.dataplane.global.signals.overrides[signalExclusionsEditor.type] || {})
      : {};
    const editedContextSignalOverride: SignalOverride = signalExclusionsEditor
      ? (activeContextSignalOverrides[signalExclusionsEditor.type] || {})
      : {};
    const editedInheritedExclusions = editedGlobalSignalOverride.exclusions || { rules: [] };
    const editedExclusions = dataplaneEditScope === "global"
      ? editedGlobalSignalOverride.exclusions
      : editedContextSignalOverride.exclusions;

    return (
      <>
        <SettingSection
          title="Dataplane"
          icon={<SettingsIcon name="dataplane" />}
          hint={
            dataplaneTab === "history"
              ? "History consent and retention autosave on the machine running kview. Global defaults apply to inheriting contexts; custom fields override them. Browser profiles do not change consent."
              : dataplaneEditScope === "context" && activeContext
              ? `Dataplane controls cached Kubernetes snapshots, namespace enrichment, metrics sampling cadence, and derived signals. Editing sparse overrides for ${activeContext}; unchanged fields inherit from global defaults.`
              : "Dataplane controls cached Kubernetes snapshots, namespace enrichment, metrics sampling cadence, and derived signals. Editing global defaults shared by all contexts without local overrides."
          }
        >
          {<Box>
            <ToggleButtonGroup
              exclusive
              size="small"
              value={dataplaneEditScope}
              onChange={(_, value: "global" | "context" | null) => {
                if (!value) return;
                setDataplaneEditScope(value);
              }}
            >
              <ToggleButton value="global">Global defaults</ToggleButton>
              <ToggleButton value="context" disabled={!activeContext}>This context</ToggleButton>
            </ToggleButtonGroup>
          </Box>}
          <Tabs
            value={dataplaneTab}
            onChange={(_, value: DataplaneTab) => setDataplaneTab(value)}
            {...overflowOnlyTabsProps}
            aria-label="Dataplane settings groups"
            sx={settingsTabsSx}
          >
            {dataplaneTabs.map((item) => (
              <Tab
                key={item.value}
                data-testid={`settings-dataplane-tab-${item.value}`}
                value={item.value}
                icon={<SettingsIcon name={item.icon} size={16} />}
                iconPosition="start"
                label={item.label}
              />
            ))}
          </Tabs>
        </SettingSection>

        {dataplaneTab === "overview" && (
          <>
            <SettingSection
              title="Profile and Scheduler"
              icon={<SettingsIcon name="profile" />}
              hint="Profiles tune observers, enrichment scope, sweep behavior, and scheduler limits together. Manual keeps cached dataplane reads but turns off automatic background work."
              actions={isContextEditing ? (
                <AppIconButton
                  tooltip="Reset section to global"
                  label="Reset section to global"
                  disabled={!hasOverrideAtPath(["profile"]) && !hasOverrideAtPath(["backgroundBudget"])}
                  onClick={() => { resetOverridePath(["profile"]); resetOverrideSection("backgroundBudget"); }}
                >
                  <RestartAltIcon fontSize="inherit" />
                </AppIconButton>
              ) : null}
            >
              <SettingGrid variant="auto">
                <SettingField
                  label="Dataplane profile"
                  hint="Choose the overall dataplane behavior. Profile changes preserve operator-tuned metrics, signals, and persistence settings."
                  overrideState={os(["profile"])}
                  onReset={() => resetOverridePath(["profile"])}
                >
                  <DenseSelectField
                    fullWidth
                    value={dp.profile}
                    onChange={(e) => {
                      const nextProfile = e.target.value as DataplaneProfile;
                      if (dataplaneEditScope === "global") {
                        setSettings((prev) => updateDataplane(prev, applyDataplaneProfile(prev.dataplane.global, nextProfile)));
                        return;
                      }
                      setDataplanePrimitive("profile", nextProfile);
                      if (isContextEditing && nextProfile === gbl.profile) resetOverridePath(["profile"]);
                    }}
                  >
                    <MenuItem value="manual">Manual: direct reads only</MenuItem>
                    <MenuItem value="focused">Focused: active/recent/favourites</MenuItem>
                    <MenuItem value="balanced">Balanced: modest idle sweep</MenuItem>
                    <MenuItem value="wide">Wide: broad adaptive coverage</MenuItem>
                    <MenuItem value="diagnostic">Diagnostic: high-load troubleshooting</MenuItem>
                  </DenseSelectField>
                </SettingField>
                <SettingField
                  label="Scheduler concurrency"
                  hint="Upper bound for all dataplane snapshot work running at once per cluster."
                  type="number"
                  value={dp.backgroundBudget.maxConcurrentPerCluster}
                  onChange={autoNum((v) => setDataplaneBudget({ maxConcurrentPerCluster: v }), ["backgroundBudget", "maxConcurrentPerCluster"])}
                  overrideState={os(["backgroundBudget", "maxConcurrentPerCluster"])}
                  onReset={() => resetOverridePath(["backgroundBudget", "maxConcurrentPerCluster"])}
                />
                <SettingField
                  label="Background concurrency"
                  hint="Upper bound for non-interactive enrichment and sweep work per cluster."
                  type="number"
                  value={dp.backgroundBudget.maxBackgroundConcurrentPerCluster}
                  onChange={autoNum((v) => setDataplaneBudget({ maxBackgroundConcurrentPerCluster: v }), ["backgroundBudget", "maxBackgroundConcurrentPerCluster"])}
                  overrideState={os(["backgroundBudget", "maxBackgroundConcurrentPerCluster"])}
                  onReset={() => resetOverridePath(["backgroundBudget", "maxBackgroundConcurrentPerCluster"])}
                />
                <SettingField
                  label="Long-run notice"
                  hint="How long snapshot work can run before the activity panel calls attention to it. 0 disables long-running snapshot activity notices."
                  type="number"
                  unit="s"
                  value={dp.backgroundBudget.longRunNoticeSec}
                  onChange={autoNum((v) => setDataplaneBudget({ longRunNoticeSec: v }), ["backgroundBudget", "longRunNoticeSec"])}
                  overrideState={os(["backgroundBudget", "longRunNoticeSec"])}
                  onReset={() => resetOverridePath(["backgroundBudget", "longRunNoticeSec"])}
                />
                <SettingField
                  label="Transient retries"
                  hint="Retry budget for transient dataplane list failures before surfacing the error."
                  type="number"
                  value={dp.backgroundBudget.transientRetries}
                  onChange={autoNum((v) => setDataplaneBudget({ transientRetries: v }), ["backgroundBudget", "transientRetries"])}
                  overrideState={os(["backgroundBudget", "transientRetries"])}
                  onReset={() => resetOverridePath(["backgroundBudget", "transientRetries"])}
                />
              </SettingGrid>
            </SettingSection>

            <SettingSection
              title="Observers and Dashboard"
              icon={<SettingsIcon name="observers" />}
              hint="Observers keep cluster-wide namespace and node snapshots reasonably fresh. Dashboard controls decide how cached dataplane data is summarized."
            >
              <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
                <SettingRow label="Observers" hint="Master switch for passive namespace and node observers." checked={dp.observers.enabled} onChange={autoToggle((v) => setDataplaneObservers({ enabled: v }), ["observers", "enabled"])} overrideState={os(["observers", "enabled"])} onReset={() => resetOverridePath(["observers", "enabled"])} />
                <SettingRow label="Namespace observer" hint="Periodically refreshes the namespace list snapshot for the active cluster." checked={dp.observers.namespacesEnabled} onChange={autoToggle((v) => setDataplaneObservers({ namespacesEnabled: v }), ["observers", "namespacesEnabled"])} overrideState={os(["observers", "namespacesEnabled"])} onReset={() => resetOverridePath(["observers", "namespacesEnabled"])} />
                <SettingRow label="Node observer" hint="Periodically refreshes node snapshots when node list access is available." checked={dp.observers.nodesEnabled} onChange={autoToggle((v) => setDataplaneObservers({ nodesEnabled: v }), ["observers", "nodesEnabled"])} overrideState={os(["observers", "nodesEnabled"])} onReset={() => resetOverridePath(["observers", "nodesEnabled"])} />
                <SettingRow label="Use cached dashboard totals" hint="Uses only cached namespace list snapshots for dashboard resource totals instead of triggering broader reads." checked={dp.dashboard.useCachedTotalsOnly} onChange={autoToggle((v) => setDataplaneDashboard({ useCachedTotalsOnly: v }), ["dashboard", "useCachedTotalsOnly"])} overrideState={os(["dashboard", "useCachedTotalsOnly"])} onReset={() => resetOverridePath(["dashboard", "useCachedTotalsOnly"])} />
              </Box>
              <SettingGrid variant="auto">
                <SettingField label="Namespace observer" hint="Seconds between passive namespace list refreshes." type="number" unit="s" value={dp.observers.namespacesIntervalSec} onChange={autoNum((v) => setDataplaneObservers({ namespacesIntervalSec: v }), ["observers", "namespacesIntervalSec"])} overrideState={os(["observers", "namespacesIntervalSec"])} onReset={() => resetOverridePath(["observers", "namespacesIntervalSec"])} />
                <SettingField label="Node observer" hint="Seconds between passive node list refreshes." type="number" unit="s" value={dp.observers.nodesIntervalSec} onChange={autoNum((v) => setDataplaneObservers({ nodesIntervalSec: v }), ["observers", "nodesIntervalSec"])} overrideState={os(["observers", "nodesIntervalSec"])} onReset={() => resetOverridePath(["observers", "nodesIntervalSec"])} />
                <SettingField label="Node backoff max" hint="Maximum node observer backoff after access or connectivity failures." type="number" unit="s" value={dp.observers.nodesBackoffMaxSec} onChange={autoNum((v) => setDataplaneObservers({ nodesBackoffMaxSec: v }), ["observers", "nodesBackoffMaxSec"])} overrideState={os(["observers", "nodesBackoffMaxSec"])} onReset={() => resetOverridePath(["observers", "nodesBackoffMaxSec"])} />
                <SettingField label="Dashboard refresh" hint="Dataplane dashboard refresh interval in seconds." type="number" unit="s" value={dp.dashboard.refreshSec} onChange={autoNum((v) => setDataplaneDashboard({ refreshSec: v }), ["dashboard", "refreshSec"])} overrideState={os(["dashboard", "refreshSec"])} onReset={() => resetOverridePath(["dashboard", "refreshSec"])} />
                <SettingField label="Signal limit" hint="Maximum number of top dashboard signals shown by default." type="number" value={dp.dashboard.signalLimit} onChange={autoNum((v) => setDataplaneDashboard({ signalLimit: v }), ["dashboard", "signalLimit"])} overrideState={os(["dashboard", "signalLimit"])} onReset={() => resetOverridePath(["dashboard", "signalLimit"])} />
                <SettingField label="Newest signal limit" hint="Maximum number of newest dashboard signals shown by the Newest filter." type="number" value={dp.dashboard.newestSignalLimit} onChange={autoNum((v) => setDataplaneDashboard({ newestSignalLimit: v }), ["dashboard", "newestSignalLimit"])} overrideState={os(["dashboard", "newestSignalLimit"])} onReset={() => resetOverridePath(["dashboard", "newestSignalLimit"])} />
              </SettingGrid>
            </SettingSection>

            <SettingSection
              title="All Context Background"
              icon={<SettingsIcon name="allContexts" />}
              hint="Optionally cycles through kube contexts with low-priority background work. Each context still follows its own effective dataplane profile, so manual contexts stay quiet and wide/diagnostic contexts may run their configured namespace sweep."
            >
              <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
                <SettingRow label="Enable all contexts" hint="Keeps non-current contexts warm enough that switching contexts can reuse recent dataplane snapshots." checked={allContext.enabled} onChange={autoToggle((v) => setAllContextEnrichment({ enabled: v }), ["allContextEnrichment", "enabled"])} overrideState={os(["allContextEnrichment", "enabled"])} onReset={() => resetOverridePath(["allContextEnrichment", "enabled"])} />
                <SettingRow label="Pause on activity" hint="Waits for the UI to be idle before touching non-current contexts." checked={allContext.pauseOnUserActivity} onChange={autoToggle((v) => setAllContextEnrichment({ pauseOnUserActivity: v }), ["allContextEnrichment", "pauseOnUserActivity"])} overrideState={os(["allContextEnrichment", "pauseOnUserActivity"])} onReset={() => resetOverridePath(["allContextEnrichment", "pauseOnUserActivity"])} />
                <SettingRow label="Pause when busy" hint="Skips a context when its dataplane scheduler already has queued or running work." checked={allContext.pauseWhenSchedulerBusy} onChange={autoToggle((v) => setAllContextEnrichment({ pauseWhenSchedulerBusy: v }), ["allContextEnrichment", "pauseWhenSchedulerBusy"])} overrideState={os(["allContextEnrichment", "pauseWhenSchedulerBusy"])} onReset={() => resetOverridePath(["allContextEnrichment", "pauseWhenSchedulerBusy"])} />
              </Box>
              <SettingGrid variant="auto">
                <SettingField label="Cycle interval" hint="Seconds between all-context background cycles." type="number" unit="s" value={allContext.intervalSec} onChange={autoNum((v) => setAllContextEnrichment({ intervalSec: v }), ["allContextEnrichment", "intervalSec"])} overrideState={os(["allContextEnrichment", "intervalSec"])} onReset={() => resetOverridePath(["allContextEnrichment", "intervalSec"])} />
                <SettingField label="Contexts / cycle" hint="Maximum kube contexts touched per cycle. Keep this low when contexts point at separate API servers." type="number" value={allContext.maxContextsPerCycle} onChange={autoNum((v) => setAllContextEnrichment({ maxContextsPerCycle: v }), ["allContextEnrichment", "maxContextsPerCycle"])} overrideState={os(["allContextEnrichment", "maxContextsPerCycle"])} onReset={() => resetOverridePath(["allContextEnrichment", "maxContextsPerCycle"])} />
                <SettingField label="Idle quiet" hint="How long the app should be quiet before all-context background work starts." type="number" unit="ms" value={allContext.idleQuietMs} onChange={autoNum((v) => setAllContextEnrichment({ idleQuietMs: v }), ["allContextEnrichment", "idleQuietMs"])} overrideState={os(["allContextEnrichment", "idleQuietMs"])} onReset={() => resetOverridePath(["allContextEnrichment", "idleQuietMs"])} />
              </SettingGrid>
            </SettingSection>
          </>
        )}

        {dataplaneTab === "enrichment" && (
          <>
            <SettingSection
              title={`${profileLabel} Namespace Enrichment`}
              icon={<SettingsIcon name="namespaceEnrichment" />}
              hint={`Enrichment warms namespace snapshots ahead of direct navigation. Profile defaults set the breadth; these controls let you tune the current browser profile. ${profileEnrichmentText}`}
            >
              <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
                <SettingRow label="Enabled" hint="Allows automatic namespace enrichment for selected targets. Manual profile disables this by default." checked={ne.enabled} onChange={autoToggle((v) => setNamespaceEnrichment({ enabled: v }), ["namespaceEnrichment", "enabled"])} overrideState={os(["namespaceEnrichment", "enabled"])} onReset={() => resetOverridePath(["namespaceEnrichment", "enabled"])} />
                <SettingRow label="Current namespace" hint="Keep the active namespace at the front of the enrichment queue." checked={ne.includeFocus} onChange={autoToggle((v) => setNamespaceEnrichment({ includeFocus: v }), ["namespaceEnrichment", "includeFocus"])} overrideState={os(["namespaceEnrichment", "includeFocus"])} onReset={() => resetOverridePath(["namespaceEnrichment", "includeFocus"])} />
                <SettingRow label="Recent" hint="Include recently visited namespaces as enrichment targets." checked={ne.includeRecent} onChange={autoToggle((v) => setNamespaceEnrichment({ includeRecent: v }), ["namespaceEnrichment", "includeRecent"])} overrideState={os(["namespaceEnrichment", "includeRecent"])} onReset={() => resetOverridePath(["namespaceEnrichment", "includeRecent"])} />
                <SettingRow label="Favourites" hint="Include favourited namespaces as enrichment targets." checked={ne.includeFavourites} onChange={autoToggle((v) => setNamespaceEnrichment({ includeFavourites: v }), ["namespaceEnrichment", "includeFavourites"])} overrideState={os(["namespaceEnrichment", "includeFavourites"])} onReset={() => resetOverridePath(["namespaceEnrichment", "includeFavourites"])} />
              </Box>
              <SettingGrid variant="auto">
                <SettingField label="Max targets" hint="Maximum namespaces considered for focused enrichment in one planning pass." type="number" value={ne.maxTargets} onChange={autoNum((v) => setNamespaceEnrichment({ maxTargets: v }), ["namespaceEnrichment", "maxTargets"])} overrideState={os(["namespaceEnrichment", "maxTargets"])} onReset={() => resetOverridePath(["namespaceEnrichment", "maxTargets"])} />
                <SettingField label="Max parallel" hint="Maximum focused enrichment workers running at once." type="number" value={ne.maxParallel} onChange={autoNum((v) => setNamespaceEnrichment({ maxParallel: v }), ["namespaceEnrichment", "maxParallel"])} overrideState={os(["namespaceEnrichment", "maxParallel"])} onReset={() => resetOverridePath(["namespaceEnrichment", "maxParallel"])} />
                <SettingField label="Idle quiet" hint="How long the UI should be quiet before background enrichment starts." type="number" unit="ms" value={ne.idleQuietMs} onChange={autoNum((v) => setNamespaceEnrichment({ idleQuietMs: v }), ["namespaceEnrichment", "idleQuietMs"])} overrideState={os(["namespaceEnrichment", "idleQuietMs"])} onReset={() => resetOverridePath(["namespaceEnrichment", "idleQuietMs"])} />
                <SettingField label="Poll interval" hint="How often the UI polls enrichment progress while work is active." type="number" unit="ms" value={ne.pollMs} onChange={autoNum((v) => setNamespaceEnrichment({ pollMs: v }), ["namespaceEnrichment", "pollMs"])} overrideState={os(["namespaceEnrichment", "pollMs"])} onReset={() => resetOverridePath(["namespaceEnrichment", "pollMs"])} />
                <SettingField label="Recent hint limit" hint="Maximum recent namespaces eligible for focused enrichment." type="number" value={ne.recentLimit} onChange={autoNum((v) => setNamespaceEnrichment({ recentLimit: v }), ["namespaceEnrichment", "recentLimit"])} overrideState={os(["namespaceEnrichment", "recentLimit"])} onReset={() => resetOverridePath(["namespaceEnrichment", "recentLimit"])} />
                <SettingField label="Favourite hint limit" hint="Maximum favourite namespaces eligible for focused enrichment." type="number" value={ne.favouriteLimit} onChange={autoNum((v) => setNamespaceEnrichment({ favouriteLimit: v }), ["namespaceEnrichment", "favouriteLimit"])} overrideState={os(["namespaceEnrichment", "favouriteLimit"])} onReset={() => resetOverridePath(["namespaceEnrichment", "favouriteLimit"])} />
              </SettingGrid>
              <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
                <SettingRow label="Namespace details" hint="Warm namespace detail snapshots used by summaries and navigation hints." checked={ne.enrichDetails} onChange={autoToggle((v) => setNamespaceEnrichment({ enrichDetails: v }), ["namespaceEnrichment", "enrichDetails"])} overrideState={os(["namespaceEnrichment", "enrichDetails"])} onReset={() => resetOverridePath(["namespaceEnrichment", "enrichDetails"])} />
                <SettingRow label="Pods" hint="Warm pod snapshots for namespace summaries, workload projections, and pod-derived signals." checked={ne.enrichPods} onChange={autoToggle((v) => setNamespaceEnrichment({ enrichPods: v }), ["namespaceEnrichment", "enrichPods"])} overrideState={os(["namespaceEnrichment", "enrichPods"])} onReset={() => resetOverridePath(["namespaceEnrichment", "enrichPods"])} />
                <SettingRow label="Deployments" hint="Warm deployment snapshots for rollout projections and namespace workload summaries." checked={ne.enrichDeployments} onChange={autoToggle((v) => setNamespaceEnrichment({ enrichDeployments: v }), ["namespaceEnrichment", "enrichDeployments"])} overrideState={os(["namespaceEnrichment", "enrichDeployments"])} onReset={() => resetOverridePath(["namespaceEnrichment", "enrichDeployments"])} />
              </Box>
              <Box sx={{ display: "flex", flexDirection: "column", gap: 0.25 }}>
                {isContextEditing && (
                  <ScopeTag
                    state={hasOverrideAtPath(["namespaceEnrichment", "warmResourceKinds"]) ? "overridden" : "inherited"}
                    onReset={() => resetOverridePath(["namespaceEnrichment", "warmResourceKinds"])}
                  />
                )}
                <SettingsMultiSelect<string>
                  id="namespace-warm-kinds"
                  label={(
                    <Box component="span" sx={{ display: "inline-flex", alignItems: "center", gap: 0.5 }}>
                      Resource snapshots warmed by enrichment
                      <InfoHint title="Namespaced list kinds that enrichment will keep warm for selected namespace targets. Wide and diagnostic profiles warm every namespaced dataplane list kind slowly within the same target and sweep caps." />
                    </Box>
                  )}
                  value={ne.warmResourceKinds}
                  options={dataplaneNamespaceWarmResourceKeys.map((kind) => ({ value: kind, label: dataplaneWarmResourceLabel(kind) }))}
                  onChange={(warmResourceKinds) => setNamespaceEnrichment({ warmResourceKinds })}
                  emptyLabel="No resources selected"
                />
              </Box>
            </SettingSection>

            <SettingSection
              title="Background Namespace Sweep"
              icon={<SettingsIcon name="sweep" />}
              hint={`Sweep slowly enriches namespaces outside the focused set while the app is idle. On this context, ${namespaces.length || "unknown"} namespaces would take about ${estimatedSweepHours || "?"} idle hour(s) at the current hourly cap.`}
            >
              <SettingRow label="Enable background sweep" hint="Allows slow idle discovery across namespaces that are not current, recent, or favourites." checked={sweep.enabled} onChange={autoToggle((v) => setNamespaceSweep({ enabled: v }), ["namespaceEnrichment", "sweep", "enabled"])} overrideState={os(["namespaceEnrichment", "sweep", "enabled"])} onReset={() => resetOverridePath(["namespaceEnrichment", "sweep", "enabled"])} />
              <SettingGrid variant="auto">
                <SettingField label="Idle quiet" hint="How long the app should be idle before sweep work starts." type="number" unit="ms" value={sweep.idleQuietMs} onChange={autoNum((v) => setNamespaceSweep({ idleQuietMs: v }), ["namespaceEnrichment", "sweep", "idleQuietMs"])} overrideState={os(["namespaceEnrichment", "sweep", "idleQuietMs"])} onReset={() => resetOverridePath(["namespaceEnrichment", "sweep", "idleQuietMs"])} />
                <SettingField label="Namespaces / cycle" hint="Maximum namespaces selected for each sweep planning cycle." type="number" value={sweep.maxNamespacesPerCycle} onChange={autoNum((v) => setNamespaceSweep({ maxNamespacesPerCycle: v }), ["namespaceEnrichment", "sweep", "maxNamespacesPerCycle"])} overrideState={os(["namespaceEnrichment", "sweep", "maxNamespacesPerCycle"])} onReset={() => resetOverridePath(["namespaceEnrichment", "sweep", "maxNamespacesPerCycle"])} />
                <SettingField label="Namespaces / hour" hint="Hourly cap that keeps sweep work gentle on large clusters." type="number" value={sweep.maxNamespacesPerHour} onChange={autoNum((v) => setNamespaceSweep({ maxNamespacesPerHour: v }), ["namespaceEnrichment", "sweep", "maxNamespacesPerHour"])} overrideState={os(["namespaceEnrichment", "sweep", "maxNamespacesPerHour"])} onReset={() => resetOverridePath(["namespaceEnrichment", "sweep", "maxNamespacesPerHour"])} />
                <SettingField label="Re-enrich after" hint="Minimum age before a namespace is eligible for sweep enrichment again." type="number" unit="min" value={sweep.minReenrichIntervalMinutes} onChange={autoNum((v) => setNamespaceSweep({ minReenrichIntervalMinutes: v }), ["namespaceEnrichment", "sweep", "minReenrichIntervalMinutes"])} overrideState={os(["namespaceEnrichment", "sweep", "minReenrichIntervalMinutes"])} onReset={() => resetOverridePath(["namespaceEnrichment", "sweep", "minReenrichIntervalMinutes"])} />
                <SettingField label="Max parallel" hint="Maximum sweep workers running at once." type="number" value={sweep.maxParallel} onChange={autoNum((v) => setNamespaceSweep({ maxParallel: v }), ["namespaceEnrichment", "sweep", "maxParallel"])} overrideState={os(["namespaceEnrichment", "sweep", "maxParallel"])} onReset={() => resetOverridePath(["namespaceEnrichment", "sweep", "maxParallel"])} />
              </SettingGrid>
              <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
                <SettingRow label="Pause on activity" hint="Stop sweep work while the operator is actively navigating or filtering." checked={sweep.pauseOnUserActivity} onChange={autoToggle((v) => setNamespaceSweep({ pauseOnUserActivity: v }), ["namespaceEnrichment", "sweep", "pauseOnUserActivity"])} overrideState={os(["namespaceEnrichment", "sweep", "pauseOnUserActivity"])} onReset={() => resetOverridePath(["namespaceEnrichment", "sweep", "pauseOnUserActivity"])} />
                <SettingRow label="Pause when busy" hint="Stop sweep work while the dataplane scheduler is already occupied." checked={sweep.pauseWhenSchedulerBusy} onChange={autoToggle((v) => setNamespaceSweep({ pauseWhenSchedulerBusy: v }), ["namespaceEnrichment", "sweep", "pauseWhenSchedulerBusy"])} overrideState={os(["namespaceEnrichment", "sweep", "pauseWhenSchedulerBusy"])} onReset={() => resetOverridePath(["namespaceEnrichment", "sweep", "pauseWhenSchedulerBusy"])} />
                <SettingRow label="Pause on rate limits" hint="Stop sweep work when recent requests suggest rate limiting or connectivity trouble." checked={sweep.pauseOnRateLimitOrConnectivityIssues} onChange={autoToggle((v) => setNamespaceSweep({ pauseOnRateLimitOrConnectivityIssues: v }), ["namespaceEnrichment", "sweep", "pauseOnRateLimitOrConnectivityIssues"])} overrideState={os(["namespaceEnrichment", "sweep", "pauseOnRateLimitOrConnectivityIssues"])} onReset={() => resetOverridePath(["namespaceEnrichment", "sweep", "pauseOnRateLimitOrConnectivityIssues"])} />
                <SettingRow label="Include system namespaces" hint="Allows sweep to include kube-system and other system namespaces." checked={sweep.includeSystemNamespaces} onChange={autoToggle((v) => setNamespaceSweep({ includeSystemNamespaces: v }), ["namespaceEnrichment", "sweep", "includeSystemNamespaces"])} overrideState={os(["namespaceEnrichment", "sweep", "includeSystemNamespaces"])} onReset={() => resetOverridePath(["namespaceEnrichment", "sweep", "includeSystemNamespaces"])} />
              </Box>
            </SettingSection>
          </>
        )}

        {dataplaneTab === "metrics" && (
          <SettingSection
            title="Metrics (metrics.k8s.io)"
            icon={<SettingsIcon name="metrics" />}
            hint="Real-time pod and node usage from metrics-server. This section controls metrics sampling only. Disabled automatically when the API is missing or RBAC denies it; this toggle adds a soft gate on top of capability detection."
          >
            <SettingRow
              label="Enable metrics integration"
              hint="Allows dataplane to request metrics.k8s.io snapshots when the cluster and RBAC permit it."
              checked={dp.metrics.enabled}
              onChange={autoToggle((v) => {
                if (dataplaneEditScope === "context") setContextMetricsEnabled(v);
                else setDataplaneMetrics({ enabled: v });
              }, ["metrics", "enabled"])}
              overrideState={os(["metrics", "enabled"])}
              onReset={() => resetContextMetricsOverride()}
            />
            <SettingGrid variant="auto">
              <SettingField label="Pod metrics TTL" hint="Minimum age before pod metrics snapshots are refreshed." type="number" unit="s" value={dp.metrics.podMetricsTtlSec} onChange={autoNum((v) => setDataplaneMetrics({ podMetricsTtlSec: v }), ["metrics", "podMetricsTtlSec"])} overrideState={os(["metrics", "podMetricsTtlSec"])} onReset={() => resetOverridePath(["metrics", "podMetricsTtlSec"])} />
              <SettingField label="Node metrics TTL" hint="Minimum age before node metrics snapshots are refreshed." type="number" unit="s" value={dp.metrics.nodeMetricsTtlSec} onChange={autoNum((v) => setDataplaneMetrics({ nodeMetricsTtlSec: v }), ["metrics", "nodeMetricsTtlSec"])} overrideState={os(["metrics", "nodeMetricsTtlSec"])} onReset={() => resetOverridePath(["metrics", "nodeMetricsTtlSec"])} />
            </SettingGrid>
          </SettingSection>
        )}

        {dataplaneTab === "cache" && (
          <>
            <SettingSection
              title="Persisted Dataplane Cache"
              icon={<SettingsIcon name="persistence" />}
              hint="Persisted snapshots keep the last observed list data on this device for restart recovery and cached quick access search. Results are stale until refreshed by the cluster."
            >
              <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
                <SettingRow label="Persist dataplane snapshots" hint="Stores eligible dataplane list snapshots on disk so kview can hydrate the cache on restart." checked={dp.persistence.enabled} onChange={autoToggle((v) => setDataplanePersistence({ enabled: v }), ["persistence", "enabled"])} overrideState={os(["persistence", "enabled"])} onReset={() => resetOverridePath(["persistence", "enabled"])} />
                <SettingRow label="Manual refresh bypasses TTL" hint="A user-triggered refresh fetches live data even when the cached snapshot is still inside its TTL." checked={dp.snapshots.manualRefreshBypassesTtl} onChange={autoToggle((v) => setDataplaneSnapshots({ manualRefreshBypassesTtl: v }), ["snapshots", "manualRefreshBypassesTtl"])} overrideState={os(["snapshots", "manualRefreshBypassesTtl"])} onReset={() => resetOverridePath(["snapshots", "manualRefreshBypassesTtl"])} />
                <SettingRow label="Invalidate after known mutations" hint="Drops affected cached snapshots after kview performs a known mutating action." checked={dp.snapshots.invalidateAfterKnownMutations} onChange={autoToggle((v) => setDataplaneSnapshots({ invalidateAfterKnownMutations: v }), ["snapshots", "invalidateAfterKnownMutations"])} overrideState={os(["snapshots", "invalidateAfterKnownMutations"])} onReset={() => resetOverridePath(["snapshots", "invalidateAfterKnownMutations"])} />
              </Box>
              <Box sx={{ maxWidth: 240 }}>
                <SettingField
                  label="Max persisted age"
                  hint="Snapshots older than this age are not hydrated on restart and are removed from the bbolt cache during persistence cleanup."
                  type="number"
                  unit="h"
                  value={dp.persistence.maxAgeHours}
                  onChange={autoNum((v) => setDataplanePersistence({ maxAgeHours: v }), ["persistence", "maxAgeHours"])}
                  overrideState={os(["persistence", "maxAgeHours"])}
                  onReset={() => resetOverridePath(["persistence", "maxAgeHours"])}
                />
              </Box>
            </SettingSection>

            <SettingSection
              title="Snapshot TTLs"
              icon={<SettingsIcon name="ttl" />}
              hint="TTL values control how long cached list snapshots are treated as fresh before dataplane schedules a live refresh. They do not override manual refresh when bypass is enabled."
            >
              <SettingGrid variant="three">
                {dataplaneTTLResourceKeys.map((key) => (
                  <SettingField
                    key={key}
                    label={`${getResourceLabel(key as ListResourceKey)} TTL`}
                    type="number"
                    unit="s"
                    value={dp.snapshots.ttlSec[key]}
                    onChange={autoNum((v) => setDataplaneSnapshots({ ttlSec: { ...dp.snapshots.ttlSec, [key]: v } }), ["snapshots", "ttlSec", key])}
                    overrideState={os(["snapshots", "ttlSec", key])}
                    onReset={() => resetOverridePath(["snapshots", "ttlSec", key])}
                  />
                ))}
              </SettingGrid>
            </SettingSection>
          </>
        )}

        {dataplaneTab === "signals" && (
          <SettingSection
            title="Signal Catalog"
            icon={<SettingsIcon name="signals" />}
            hint="Signal cards define enable/severity/priority plus detector-specific emission thresholds. Scope follows the Dataplane context switch above."
            actions={
              <AppIconButton
                tooltip={dataplaneEditScope === "context" ? "Reset context signal overrides and thresholds" : "Reset all signal defaults and thresholds"}
                label="Reset signals"
                onClick={() => {
                  if (dataplaneEditScope === "context") resetOverrideSection("signals");
                  else setDataplaneSignals(signalDefaults);
                }}
              >
                <RestartAltIcon fontSize="inherit" />
              </AppIconButton>
            }
          >
            <Box sx={[settingsItemCardSx, { gap: 1 }]}>
              <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1, flexWrap: "wrap" }}>
                <Box>
                  <Typography variant="subtitle2">Signal memory</Typography>
                  <Typography variant="body2" color="text.secondary">
                    kview retains at most 30 distinct UTC observation days per stable signal identity. Export it through Settings transfer, or reset the active context locally.
                  </Typography>
                </Box>
                <AppButton
                  variant="outlined"
                  color="warning"
                  disabled={!activeContext || signalHistoryResetBusy}
                  onClick={() => void resetActiveContextSignalHistory()}
                >
                  {signalHistoryResetBusy ? "Resetting…" : "Reset context memory"}
                </AppButton>
              </Box>
              {signalHistoryMessage ? <Alert severity={signalHistoryMessage.severity}>{signalHistoryMessage.text}</Alert> : null}
            </Box>
            <SettingField
              label="Filter signals"
              value={signalCatalogQuery}
              onChange={(v) => setSignalCatalogQuery(v)}
              hint={dataplaneEditScope === "context" && activeContext ? `Editing context overrides for ${activeContext}.` : "Editing global defaults."}
            />
            {signalCatalogError ? <Alert severity="warning">{signalCatalogError}</Alert> : null}
            {filteredSignalCatalog.length === 0 ? (
              <Typography variant="body2" color="text.secondary">
                No signal definitions match the current filter.
              </Typography>
            ) : (
              <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
                <SettingsSortList key={signalListId}>
                {filteredSignalCatalog.map((item) => {
                  const globalOverride = settings.dataplane.global.signals.overrides[item.type] || {};
                  const contextOverride = activeContextSignalOverrides[item.type] || {};
                  const override = dataplaneEditScope === "global" ? globalOverride : contextOverride;
                  const inheritedEnabled = dataplaneEditScope === "context" ? (globalOverride.enabled ?? item.defaultEnabled) : item.defaultEnabled;
                  const inheritedSeverity = dataplaneEditScope === "context" ? (globalOverride.severity || item.defaultSeverity || "low") : (item.defaultSeverity || "low");
                  const inheritedPriority = dataplaneEditScope === "context" ? (globalOverride.priority ?? item.defaultPriority) : item.defaultPriority;
                  const inheritedExclusions = dataplaneEditScope === "context" ? (globalOverride.exclusions || { rules: [] }) : { rules: [] };
                  const effectiveExclusions = override.exclusions || inheritedExclusions;
                  const exclusionCount = effectiveExclusions.rules.length;
                  const enabledExclusionCount = effectiveExclusions.rules.filter((rule) => rule.enabled !== false).length;
                  const enabledChecked = override.enabled ?? inheritedEnabled;
                  const severityValue = override.severity || inheritedSeverity;
                  const priorityValue = signalPriorityFor(item);
                  const changed = Object.keys(override).length > 0 || signalThresholdCustomized(item.type);
                  const inheritedSignalOverride: Partial<SignalOverride> = {
                    enabled: inheritedEnabled,
                    severity: inheritedSeverity as SignalOverride["severity"],
                    priority: inheritedPriority,
                    exclusions: inheritedExclusions,
                  };
                  const signalThresholdChangedLabels = (): string[] => {
                    const contextPathChanged = (path: string[]) => dataplaneEditScope === "context" && isContextEditing && hasOverrideAtPath(path);
                    switch (item.type) {
                      case "pod_restarts":
                        return contextPathChanged(["signals", "detectors", "pod_restarts", "restartCount"]) ||
                          (dataplaneEditScope === "global" && signalDetectors.pod_restarts.restartCount !== signalDefaults.detectors.pod_restarts.restartCount)
                          ? ["restart count"]
                          : [];
                      case "container_near_limit":
                        return contextPathChanged(["signals", "detectors", "container_near_limit", "percent"]) ||
                          (dataplaneEditScope === "global" && signalDetectors.container_near_limit.percent !== signalDefaults.detectors.container_near_limit.percent)
                          ? ["container percent"]
                          : [];
                      case "node_resource_pressure":
                        return contextPathChanged(["signals", "detectors", "node_resource_pressure", "percent"]) ||
                          (dataplaneEditScope === "global" && signalDetectors.node_resource_pressure.percent !== signalDefaults.detectors.node_resource_pressure.percent)
                          ? ["node percent"]
                          : [];
                      case "resource_quota_pressure": {
                        const labels: string[] = [];
                        if (
                          contextPathChanged(["signals", "detectors", "resource_quota_pressure", "warnPercent"]) ||
                          (dataplaneEditScope === "global" && signalDetectors.resource_quota_pressure.warnPercent !== signalDefaults.detectors.resource_quota_pressure.warnPercent)
                        ) labels.push("warn percent");
                        if (
                          contextPathChanged(["signals", "detectors", "resource_quota_pressure", "criticalPercent"]) ||
                          (dataplaneEditScope === "global" && signalDetectors.resource_quota_pressure.criticalPercent !== signalDefaults.detectors.resource_quota_pressure.criticalPercent)
                        ) labels.push("critical percent");
                        return labels;
                      }
                      case "long_running_job":
                        return contextPathChanged(["signals", "longRunningJobSec"]) ||
                          (dataplaneEditScope === "global" && dp.signals.longRunningJobSec !== signalDefaults.longRunningJobSec)
                          ? ["long running job"]
                          : [];
                      case "cronjob_no_recent_success":
                        return contextPathChanged(["signals", "cronJobNoRecentSuccessSec"]) ||
                          (dataplaneEditScope === "global" && dp.signals.cronJobNoRecentSuccessSec !== signalDefaults.cronJobNoRecentSuccessSec)
                          ? ["no recent success"]
                          : [];
                      case "stale_transitional_helm_release":
                        return contextPathChanged(["signals", "staleHelmReleaseSec"]) ||
                          (dataplaneEditScope === "global" && dp.signals.staleHelmReleaseSec !== signalDefaults.staleHelmReleaseSec)
                          ? ["stale release"]
                          : [];
                      case "potentially_unused_pvc":
                      case "potentially_unused_serviceaccount":
                        return contextPathChanged(["signals", "unusedResourceAgeSec"]) ||
                          (dataplaneEditScope === "global" && dp.signals.unusedResourceAgeSec !== signalDefaults.unusedResourceAgeSec)
                          ? ["unused age"]
                          : [];
                      case "pod_young_frequent_restarts":
                        return contextPathChanged(["signals", "podYoungRestartWindowSec"]) ||
                          (dataplaneEditScope === "global" && dp.signals.podYoungRestartWindowSec !== signalDefaults.podYoungRestartWindowSec)
                          ? ["young restart window"]
                          : [];
                      case "deployment_unavailable":
                        return contextPathChanged(["signals", "deploymentUnavailableSec"]) ||
                          (dataplaneEditScope === "global" && dp.signals.deploymentUnavailableSec !== signalDefaults.deploymentUnavailableSec)
                          ? ["unavailable duration"]
                          : [];
                      default:
                        return [];
                    }
                  };
                  const changedControls = [
                    ...(override.enabled !== undefined ? ["enabled state"] : []),
                    ...(override.severity !== undefined ? ["severity"] : []),
                    ...(override.priority !== undefined ? ["display priority"] : []),
                    ...(override.exclusions !== undefined ? ["exclusion rules"] : []),
                    ...signalThresholdChangedLabels(),
                  ];
                  const customTooltip = `Custom settings: ${changedControls.join(", ")}. Reset returns this signal to ${dataplaneEditScope === "context" ? "global" : "default"} values.`;
                  const renderSignalThresholdControls = () => {
                    switch (item.type) {
                      case "pod_restarts":
                        return <SettingField label="Restart count" hint={`Default: ${signalDefaults.detectors.pod_restarts.restartCount}.`} type="number" value={signalDetectors.pod_restarts.restartCount} onChange={numChange((v) => setDataplaneSignals({ detectors: { ...signalDetectors, pod_restarts: { restartCount: v } } }))} />;
                      case "container_near_limit":
                        return <SettingField label="Percent" hint={`Default: ${signalDefaults.detectors.container_near_limit.percent}%.`} type="number" unit="%" value={signalDetectors.container_near_limit.percent} onChange={numChange((v) => setDataplaneSignals({ detectors: { ...signalDetectors, container_near_limit: { percent: v } } }))} />;
                      case "node_resource_pressure":
                        return <SettingField label="Percent" hint={`Default: ${signalDefaults.detectors.node_resource_pressure.percent}%.`} type="number" unit="%" value={signalDetectors.node_resource_pressure.percent} onChange={numChange((v) => setDataplaneSignals({ detectors: { ...signalDetectors, node_resource_pressure: { percent: v } } }))} />;
                      case "resource_quota_pressure":
                        return (
                          <SettingGrid variant="auto">
                            <SettingField label="Warn percent" hint={`Default: ${signalDefaults.detectors.resource_quota_pressure.warnPercent}%.`} type="number" unit="%" value={signalDetectors.resource_quota_pressure.warnPercent} onChange={numChange((v) => setDataplaneSignals({ detectors: { ...signalDetectors, resource_quota_pressure: { ...signalDetectors.resource_quota_pressure, warnPercent: v } } }))} />
                            <SettingField label="Critical percent" hint={`Default: ${signalDefaults.detectors.resource_quota_pressure.criticalPercent}%.`} type="number" unit="%" value={signalDetectors.resource_quota_pressure.criticalPercent} onChange={numChange((v) => setDataplaneSignals({ detectors: { ...signalDetectors, resource_quota_pressure: { ...signalDetectors.resource_quota_pressure, criticalPercent: v } } }))} />
                          </SettingGrid>
                        );
                      case "long_running_job":
                        return <SettingField label="Long running job" hint={`Default: ${signalDefaults.longRunningJobSec}s.`} type="number" unit="s" value={dp.signals.longRunningJobSec} onChange={numChange((v) => setDataplaneSignals({ longRunningJobSec: v }))} />;
                      case "cronjob_no_recent_success":
                        return <SettingField label="No recent success" hint={`Default: ${signalDefaults.cronJobNoRecentSuccessSec}s.`} type="number" unit="s" value={dp.signals.cronJobNoRecentSuccessSec} onChange={numChange((v) => setDataplaneSignals({ cronJobNoRecentSuccessSec: v }))} />;
                      case "stale_transitional_helm_release":
                        return <SettingField label="Stale release" hint={`Default: ${signalDefaults.staleHelmReleaseSec}s.`} type="number" unit="s" value={dp.signals.staleHelmReleaseSec} onChange={numChange((v) => setDataplaneSignals({ staleHelmReleaseSec: v }))} />;
                      case "potentially_unused_pvc":
                      case "potentially_unused_serviceaccount":
                        return <SettingField label="Unused age" hint={`Default: ${signalDefaults.unusedResourceAgeSec}s.`} type="number" unit="s" value={dp.signals.unusedResourceAgeSec} onChange={numChange((v) => setDataplaneSignals({ unusedResourceAgeSec: v }))} />;
                      case "pod_young_frequent_restarts":
                        return <SettingField label="Young restart window" hint={`Default: ${signalDefaults.podYoungRestartWindowSec}s.`} type="number" unit="s" value={dp.signals.podYoungRestartWindowSec} onChange={numChange((v) => setDataplaneSignals({ podYoungRestartWindowSec: v }))} />;
                      case "deployment_unavailable":
                        return <SettingField label="Unavailable duration" hint={`Default: ${signalDefaults.deploymentUnavailableSec}s.`} type="number" unit="s" value={dp.signals.deploymentUnavailableSec} onChange={numChange((v) => setDataplaneSignals({ deploymentUnavailableSec: v }))} />;
                      default:
                        return null;
                    }
                  };
                  return (
                    <SettingsSortCard key={item.type} listId={signalListId} itemId={item.type} sx={[settingsItemCardSx, { gap: 1.25 }]}>
                      <SettingsItemHeader title={item.label.trim() || item.type}
                        listId={signalListId} itemId={item.type}
                        itemIds={filteredSignalCatalog.map(signal => signal.type)}
                        onMove={(from, to) => setSettings(prev => moveSignalInScope(prev, signalCatalog, dataplaneEditScope, activeContext, from, to))}
                      >
                        <InfoHint title={`Signal type: ${item.type}. Reason: ${item.likelyCause || item.calculatedData || "Backend-defined dataplane signal."}`} />
                        {changed ? <ScopeTag state="overridden" onReset={() => resetSignalCard(item.type)} tooltip={customTooltip} /> : null}
                        <Badge
                          badgeContent={exclusionCount}
                          color={enabledExclusionCount > 0 ? "primary" : "default"}
                          max={50}
                          sx={{ "& .MuiBadge-badge": { right: -2, top: 2 } }}
                        >
                          <AppButton
                            variant="outlined"
                            size="small"
                            aria-label={`Exclusions: ${exclusionCount} rule${exclusionCount === 1 ? "" : "s"}, ${enabledExclusionCount} enabled`}
                            onClick={() => setSignalExclusionsEditor({ type: item.type, label: item.label })}
                          >
                            Exclusions
                          </AppButton>
                        </Badge>
                      </SettingsItemHeader>
                      <Box sx={{ pt: 0.25 }}>
                        <SettingGrid variant="auto">
                          <SettingRow
                            label="Enabled"
                            hint={`Default value: ${item.defaultEnabled ? "enabled" : "disabled"}. Inherited value: ${inheritedEnabled ? "enabled" : "disabled"}.`}
                            checked={enabledChecked}
                            onChange={(value) => setSignalOverride(item.type, dataplaneEditScope, { enabled: value }, inheritedSignalOverride)}
                          />
                          <SettingField
                            label="Severity"
                            hint={`Default value: ${item.defaultSeverity || "dynamic"}. Inherited value: ${inheritedSeverity}.`}
                          >
                            <DenseSelectField
                              fullWidth
                              value={severityValue}
                              onChange={(e) => {
                                const value = e.target.value;
                                setSignalOverride(item.type, dataplaneEditScope, {
                                  severity: value as SignalOverride["severity"],
                                }, inheritedSignalOverride);
                              }}
                            >
                              <MenuItem value="low">Low</MenuItem>
                              <MenuItem value="medium">Medium</MenuItem>
                              <MenuItem value="high">High</MenuItem>
                            </DenseSelectField>
                          </SettingField>
                          <SettingField
                            label="Priority"
                            hint={`Move the card to change display priority. Default value: ${item.defaultPriority}. Inherited value: ${inheritedPriority}.`}
                          >
                            <TextField
                              size="small"
                              fullWidth
                              value={priorityValue}
                              slotProps={{ input: { readOnly: true } }}
                            />
                          </SettingField>
                        </SettingGrid>
                      </Box>
                      <Box sx={{ pt: 0.25 }}>
                        {renderSignalThresholdControls()}
                      </Box>
                    </SettingsSortCard>
                  );
                })}
                </SettingsSortList>
              </Box>
            )}
          </SettingSection>
        )}
        {signalExclusionsEditor ? (
          <SignalExclusionsDialog
            open
            signalLabel={signalExclusionsEditor.label}
            scope={dataplaneEditScope}
            contextName={activeContext}
            inheritedRules={dataplaneEditScope === "context" ? editedInheritedExclusions.rules : []}
            exclusions={editedExclusions}
            onClose={() => setSignalExclusionsEditor(null)}
            onSave={(exclusions) => setSignalOverride(
              signalExclusionsEditor.type,
              dataplaneEditScope,
              { exclusions },
              { exclusions: dataplaneEditScope === "context" ? editedInheritedExclusions : { rules: [] } },
            )}
            onUseInherited={() => setSignalOverride(
              signalExclusionsEditor.type,
              "context",
              { exclusions: undefined },
              { exclusions: editedInheritedExclusions },
            )}
            onPreview={(exclusions) => apiPost<SignalExclusionPreview>(
              "/api/dataplane/signals/exclusions/preview",
              token,
              { signalType: signalExclusionsEditor.type, exclusions },
              { headers: activeContext ? { "X-Kview-Context": activeContext } : undefined },
            )}
          />
        ) : null}
      </>
    );
  };

  const renderImportExport = () => (
    <>
    <SettingSection
      title="Import / Export"
      icon={<SettingsIcon name="importExport" />}
      hint="Full profile backup includes settings and local app state (favourite/recent namespaces, sidebar state). Transfer bundles are section-based and safer for sharing with a team."
    >
      <Typography variant="subtitle2">Transfer bundle</Typography>
      <Typography variant="body2" color="text.secondary">
        Export only selected shared sections. Use this for team hand-off or partial restore.
      </Typography>
      <List dense disablePadding sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", md: "1fr 1fr" }, gap: 0.25 }}>
        {settingsTransferSections.map((item) => (
          <ListItemButton
            key={item.id}
            dense
            onClick={() => toggleTransferSection(item.id, !transferSections.includes(item.id), setTransferSections)}
            sx={{ borderRadius: 1 }}
          >
            <ListItemIcon sx={{ minWidth: 32 }}>
              <Checkbox
                edge="start"
                size="small"
                checked={transferSections.includes(item.id)}
                tabIndex={-1}
                disableRipple
              />
            </ListItemIcon>
            <ListItemText primary={item.label} />
          </ListItemButton>
        ))}
      </List>
      <Box sx={actionRowSx}>
        <AppButton intent="primary" onClick={() => void exportTransferSettings()}>
          Export transfer bundle
        </AppButton>
      </Box>
      <Divider />
      <Typography variant="subtitle2">Full profile backup</Typography>
      <Typography variant="body2" color="text.secondary">
        Exports the complete local profile: all user settings plus app state such as favourite namespaces, recent namespaces, recent sections, and sidebar/activity layout.
      </Typography>
      <Box sx={actionRowSx}>
        <AppButton
          intent="secondary"
          onClick={() => {
            const blob = new Blob([exportFullProfileJSON({ settings, appState })], { type: "application/json" });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = "kview-full-profile.json";
            a.click();
            URL.revokeObjectURL(url);
          }}
        >
          Export full profile
        </AppButton>
        <AppButton
          intent="warning"
          onClick={() => {
            if (!window.confirm("Reset settings to defaults? This will overwrite the current settings profile.")) return;
            resetSettings();
          }}
        >
          Reset to defaults
        </AppButton>
      </Box>
      <Divider />
      <Typography variant="subtitle2">Import</Typography>
      <AppButton component="label" sx={{ alignSelf: "flex-start" }}>
        Upload JSON file
        <input
          type="file"
          accept="application/json,.json"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            void importSettingsFile(file);
            e.target.value = "";
          }}
        />
      </AppButton>
      <HighlightedJsonTextArea value={importText} onChange={setImportText} />
      {transferBundle ? (
        <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
          <Alert severity="info">
            Transfer bundle detected. Review the sections before importing.
          </Alert>
          <List dense disablePadding sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", md: "1fr 1fr" }, gap: 0.25 }}>
            {settingsTransferSections
              .filter((item) => settingsTransferSectionIds(transferBundle).includes(item.id))
              .map((item) => (
                <Box key={item.id} sx={{ border: "1px solid var(--panel-border)", borderRadius: 1, px: 1, py: 0.75 }}>
                  <Typography variant="body2">{item.label}</Typography>
                  <Typography variant="caption" color="text.secondary">
                    {transferSectionSummary(transferBundle, item.id)}
                  </Typography>
                </Box>
              ))}
          </List>
        </Box>
      ) : null}
      <Box sx={actionRowSx}>
        <AppButton
          intent="primary"
          onClick={() => void importSettingsText(importText)}
          disabled={!importText.trim()}
        >
          Import JSON
        </AppButton>
        <AppButton variant="text" onClick={() => setImportText("")}>Clear</AppButton>
      </Box>
      {importMessage ? <Alert severity={importMessage.severity}>{importMessage.text}</Alert> : null}
    </SettingSection>

    </>
  );

  return (
    <Box data-testid="settings-view" sx={settingsShellSx}>
      <Paper
        className="kview-native-scrollbar"
        variant="outlined"
        sx={sideRailPaperSx}
      >
        <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <Typography variant="overline" color="text.secondary">Settings</Typography>
          <AppIconButton label="Close Settings" tooltip="Close Settings" onClick={onClose}>
            <CloseIcon fontSize="small" />
          </AppIconButton>
        </Box>
        <List dense disablePadding>
          {sections.map((item) => (
            <ListItemButton
              key={item.id}
              data-testid={`settings-nav-${item.id}`}
              selected={section === item.id}
              onClick={() => setSection(item.id)}
              sx={sideRailListItemSx}
            >
              <ListItemIcon sx={sideRailIconSx(section === item.id)}>
                <SettingsIcon name={item.icon} size={17} />
              </ListItemIcon>
              <ListItemText
                primary={item.label}
                slotProps={{ primary: { variant: "body2" } }}
                sx={sideRailListTextSx}
              />
            </ListItemButton>
          ))}
        </List>
      </Paper>
      <Box className="kview-native-scrollbar" sx={settingsMainSurfaceSx}>
        {section === "appearance" ? renderAppearance() : null}
        {section === "profiles" ? renderProfiles() : null}
        {section === "keyboard" ? renderKeyboard() : null}
        {section === "smartFilters" ? renderSmartFilters() : null}
        {section === "resourceTags" ? renderResourceTags() : null}
        {section === "linksMacros" ? renderLinksMacros() : null}
        {section === "commands" ? <PodToolsSettingsSection settings={settings} setSettings={setSettings} /> : null}
        {section === "actions" ? <CustomActionsSettingsSection settings={settings} setSettings={setSettings} /> : null}
        <Box data-testid="settings-section-dataplane" sx={[settingsStackSx, { maxWidth: 900, display: section === "dataplane" ? "flex" : "none" }]}>
          {section === "dataplane" ? renderDataplane() : null}
          <HistorySettings token={token} context={activeContext} scope={dataplaneEditScope}
            active={section === "dataplane" && dataplaneTab === "history"} />
        </Box>
        {section === "importExport" ? renderImportExport() : null}
      </Box>
    {renderCreationDialog()}
    {pendingImport && pendingImport.context === activeContext && pendingImport.token === token ? (
      <SettingsImportReviewDialog
        document={pendingImport.document} text={pendingImport.text}
        token={token} activeContext={activeContext} contextOptions={contextOptions}
        settings={settings} appState={appState} replaceSettings={replaceSettings} setAppState={setAppState}
        onImportAppState={onImportAppState}
        setImportText={setImportText} setImportMessage={setImportMessage} onClose={closeImportReview}
      />
    ) : null}
    </Box>
  );
}
