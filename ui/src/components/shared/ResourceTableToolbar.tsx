import React from "react";
import {
  Box,
  Chip,
  FormControl,
  InputAdornment,
  InputLabel,
  MenuItem,
  ListItemIcon,
  Menu,
  Select,
  TextField,
} from "@mui/material";
import ChecklistOutlinedIcon from "@mui/icons-material/ChecklistOutlined";
import ArrowDropDownIcon from "@mui/icons-material/ArrowDropDown";
import { getActionPresentation, actionPresentationIcon } from "../../utils/actionPresentation";
import CloseIcon from "@mui/icons-material/Close";
import LocalOfferOutlinedIcon from "@mui/icons-material/LocalOfferOutlined";
import SearchOutlinedIcon from "@mui/icons-material/SearchOutlined";
import { AppButton, AppIconButton } from "./AppActions";
import { GridToolbarContainer } from "@mui/x-data-grid";
import type { QuickFilter } from "../../utils/listFilters";
import { refreshOptions } from "../../utils/listFilters";
import { actionRowSx } from "../../theme/sxTokens";
import ScopedCountChip, { activeChipSx } from "./ScopedCountChip";
import type { SavedResourceViewDefinition } from "../../settings";
import SavedViewPicker from "./SavedViewPicker";

function quickFilterChipSx(filter: QuickFilter, selected: boolean) {
  const color = /^#[0-9a-fA-F]{6}$/.test(filter.color || "") ? filter.color : "";
  if (!color) return selected ? activeChipSx("primary") : undefined;
  return {
    "--scoped-chip-bg": `${color}22`,
    "--scoped-chip-fg": color,
    "--scoped-chip-border": `${color}99`,
    ...(selected ? { border: `2px solid ${color}` } : {}),
  };
}

export type ResourceTableToolbarProps = {
  bulk?: { active: boolean; count: number; onToggle: () => void; actions: { action: string; operation: string; label: string }[]; onReview: (operation: string) => void };
  filterLabel: string;
  filter: string;
  onFilterChange: (value: string) => void;
  filterInputRef?: React.Ref<HTMLInputElement>;
  onFilterKeyDown?: React.KeyboardEventHandler<HTMLInputElement>;
  onFilterFocus?: React.FocusEventHandler<HTMLInputElement>;
  selectedQuickFilter: string | null;
  onQuickFilterToggle: (value: string) => void;
  refreshSec: number;
  onRefreshChange: (value: number) => void;
  quickFilters: QuickFilter[];
  savedViews?: SavedResourceViewDefinition[];
  showSavedViews?: boolean;
  selectedSavedViewId?: string;
  selectedSavedViewDirty?: boolean;
  onSavedViewApply?: (id: string) => void;
  onSavedViewClear?: () => void;
  onSavedViewSave?: () => void;
  onSavedViewDelete?: (id: string) => void;
  disabled?: boolean;
  showRefresh?: boolean;
};

export default function ResourceTableToolbar({
  bulk,
  filterLabel,
  filter,
  onFilterChange,
  filterInputRef,
  onFilterKeyDown,
  onFilterFocus,
  selectedQuickFilter,
  onQuickFilterToggle,
  refreshSec,
  onRefreshChange,
  quickFilters,
  savedViews = [],
  showSavedViews = true,
  selectedSavedViewId = "",
  selectedSavedViewDirty = false,
  onSavedViewApply,
  onSavedViewClear,
  onSavedViewSave,
  onSavedViewDelete,
  disabled = false,
  showRefresh = true,
}: ResourceTableToolbarProps) {
  const [anchor, setAnchor] = React.useState<HTMLElement | null>(null);
  const menuId = React.useId();
  React.useEffect(() => { if (!bulk?.active || !bulk.count) setAnchor(null); }, [bulk?.active, bulk?.count]);
  return (
    <GridToolbarContainer sx={{ display: "flex", flexDirection: "column", gap: 1, p: 1 }}>
      <Box sx={{ display: "flex", gap: 1, alignItems: "center", flexWrap: "wrap", width: "100%", minWidth: 0 }}>
        <TextField
          size="small"
          label={filterLabel}
          value={filter}
          onChange={(e) => onFilterChange(e.target.value)}
          inputRef={filterInputRef}
          onKeyDown={onFilterKeyDown}
          onFocus={onFilterFocus}
          sx={{ flex: "0 1 340px", width: "100%", minWidth: 0, maxWidth: "100%" }}
          disabled={disabled}
          slotProps={{
            input: {
              endAdornment: filter ? (
                <InputAdornment position="end">
                  <AppIconButton tooltip="Clear filter" label="Clear filter" onClick={() => onFilterChange("")}>
                    <CloseIcon fontSize="small" />
                  </AppIconButton>
                </InputAdornment>
              ) : undefined,
            },
          }}
        />
        {showRefresh ? (
          <FormControl size="small" sx={{ minWidth: 120 }}>
            <InputLabel id="refresh-label">Refresh</InputLabel>
            <Select
              labelId="refresh-label"
              label="Refresh"
              value={refreshSec}
              onChange={(e) => onRefreshChange(Number(e.target.value))}
              disabled={disabled}
            >
              {refreshOptions.map((o) => (
                <MenuItem key={o.value} value={o.value}>
                  {o.label}
                </MenuItem>
              ))}
            </Select>
          </FormControl>
        ) : null}
        {showSavedViews ? (
          <SavedViewPicker
            savedViews={savedViews}
            selectedSavedViewId={selectedSavedViewId}
            selectedSavedViewDirty={selectedSavedViewDirty}
            onSavedViewApply={onSavedViewApply}
            onSavedViewClear={onSavedViewClear}
            onSavedViewSave={onSavedViewSave}
            onSavedViewDelete={onSavedViewDelete}
            disabled={disabled}
            sx={{ minWidth: { xs: "100%", sm: 220 } }}
            clearTooltip="Clear saved view and reset table"
            saveTooltip="Save current view"
            saveSelectedTooltip="Update selected saved view"
            modifiedTooltip="The current table differs from the selected saved view. Save to update it or reselect the view to restore it."
          />
        ) : null}
        {bulk && <Box role="group" aria-label="Row selection" sx={{ ml: "auto", display: "inline-flex", alignItems: "center", gap: 0.5 }}>
          {bulk.active && <Chip size="small" variant="outlined" aria-live="polite" label={`${bulk.count} / 50 selected`} />}
          {bulk.active && <AppButton tooltip="Choose an action for selected rows" endIcon={<ArrowDropDownIcon />} disabled={!bulk.count} aria-haspopup="menu" aria-expanded={!!anchor} aria-controls={anchor ? menuId : undefined} onClick={e => setAnchor(e.currentTarget)}>
            Actions
          </AppButton>}
          {bulk.active && !!bulk.count && <Menu id={menuId} anchorEl={anchor} open={!!anchor} onClose={() => setAnchor(null)}>
            {bulk.actions.map(a => <MenuItem key={a.operation} sx={a.operation === "delete" ? { color: "error.main" } : undefined}
              onClick={() => { setAnchor(null); bulk.onReview(a.operation); }}>
                <ListItemIcon sx={{ color: "inherit" }}>{actionPresentationIcon(getActionPresentation(a.operation === "resume" ? "cronjob.resume" : a.action)?.icon)}</ListItemIcon>
                {a.label}
              </MenuItem>)}
          </Menu>}
          <AppIconButton tooltip={bulk.active ? "Exit selection mode" : "Select rows for bulk actions"}
            label={bulk.active ? "Cancel selection" : "Select"} aria-pressed={bulk.active} onClick={bulk.onToggle}>
            {bulk.active ? <CloseIcon fontSize="small" /> : <ChecklistOutlinedIcon fontSize="small" />}
          </AppIconButton>
        </Box>}
      </Box>
      {quickFilters.length > 0 && (
        <Box sx={actionRowSx}>
          {quickFilters.map((q) => {
            const selected = selectedQuickFilter === q.value;
            const isTag = q.kind === "tag";
            return (
              <ScopedCountChip
                key={q.value}
                size="small"
                color={selected ? "primary" : "default"}
                variant={selected ? "filled" : "outlined"}
                label={q.label}
                count={q.count}
                icon={isTag ? <LocalOfferOutlinedIcon /> : <SearchOutlinedIcon />}
                onClick={() => onQuickFilterToggle(q.value)}
                clickable
                disabled={disabled}
                sx={quickFilterChipSx(q, selected)}
                title={isTag ? `Tag filter: ${q.label}` : `Search filter: ${q.label}`}
              />
            );
          })}
        </Box>
      )}
    </GridToolbarContainer>
  );
}
