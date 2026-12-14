import { AppButton } from "../../shared/AppActions";
import { Fragment, useId, useState } from "react";
import { Box, Popover, TextField, Typography, useMediaQuery, useTheme } from "@mui/material";
import HistoryIcon from "@mui/icons-material/History";
import LabelOutlined from "@mui/icons-material/LabelOutlined";
import FactCheckOutlined from "@mui/icons-material/FactCheckOutlined";
import LayersOutlined from "@mui/icons-material/LayersOutlined";
import NotificationsOutlined from "@mui/icons-material/NotificationsOutlined";
import FolderOutlined from "@mui/icons-material/FolderOutlined";
import SortOutlined from "@mui/icons-material/SortOutlined";
import AccountTreeOutlined from "@mui/icons-material/AccountTreeOutlined";
import FilterAltOutlined from "@mui/icons-material/FilterAltOutlined";
import StarIcon from "@mui/icons-material/Star";
import CheckBoxIcon from "@mui/icons-material/CheckBox";
import CheckBoxOutlineBlankIcon from "@mui/icons-material/CheckBoxOutlineBlank";
import ArrowDropDownIcon from "@mui/icons-material/ArrowDropDown";
import type { DashboardSignalFilter } from "../../../types/api";
import { getDashboardSignalFilterCategoryPolicy } from "../../../utils/k8sResources";
import { namespacePopupWidth } from "../../../theme/namespacePopupWidth";
import { dropdownFieldHeight } from "../../../theme/dropdownComponents";
import ScopedCountChip from "../../shared/ScopedCountChip";

type Option = Omit<DashboardSignalFilter, "count"> & { count?: number; group: string; sections: string[] };
type Props = {
  filters: DashboardSignalFilter[];
  selected: string[];
  combined: boolean;
  facetsStale?: boolean;
  labelFor: (id: string) => string;
  onSelect: (id: string) => void;
  searchInputRef?: React.Ref<HTMLInputElement>;
  query: string;
  onQuery: (query: string) => void;
};

const groups = ["Priority / source", "Kind", "Signal", "Namespace"] as const;
function groupFor(category: string) {
  if (["priority", "derived"].includes(category)) return groups[0];
  if (category === "kind") return groups[1];
  if (category === "signal_type") return groups[2];
  if (category.startsWith("namespace")) return groups[3];
  if (category === "severity") return "Severity";
  return "More filters";
}

function optionsFor({ filters, selected, labelFor, combined }: Props) {
  const options = new Map<string, Option>();
  for (const f of filters) {
    const category = f.category || "other";
    const section = getDashboardSignalFilterCategoryPolicy(category).label;
    const previous = options.get(f.id);
    if (previous) {
      if (!previous.sections.includes(section)) previous.sections.push(section);
      continue;
    }
    options.set(f.id, { ...f, group: groupFor(category), sections: [section] });
  }
  // A saved or combined selection may not occur in the current response's top choices.
  for (const id of selected) {
    if (options.has(id)) continue;
    const prefix = id.split(":")[0];
    const category = prefix === "signal" ? "signal_type" : ["all", "top", "newest"].includes(id) ? "priority" :
      ["high", "medium", "low"].includes(id) ? "severity" : prefix;
    const key = ["open", "acknowledged"].includes(id) ? "acknowledgement" : category;
    options.set(id, { id, label: labelFor(id), category: key, group: groupFor(key), sections: [getDashboardSignalFilterCategoryPolicy(key).label] });
  }
  return [...options.values()].filter(f => f.id === "all" || selected.includes(f.id) || f.count !== 0 ||
    f.group === "Severity" || (!combined && f.group !== "More filters" &&
      !["kind", "signal_type", "namespace"].includes(f.category || "")));
}

function optionIcon(f: Option) {
  switch (f.category) {
    case "acknowledgement": return FactCheckOutlined;
    case "tag": return LabelOutlined;
    case "priority": return SortOutlined;
    case "derived": return AccountTreeOutlined;
    case "kind": return LayersOutlined;
    case "signal_type": return NotificationsOutlined;
    default: return f.group === "Namespace" ? FolderOutlined : FilterAltOutlined;
  }
}

function tone(option: Option) {
  if (option.count === 0) return "default";
  return option.severity === "high" ? "error" : option.severity === "medium" ? "warning" : option.severity === "low" ? "info" : "default";
}

export default function SignalFilterToolbar(props: Props) {
  const { selected, combined, onSelect, query, onQuery } = props;
  const theme = useTheme();
  const narrow = useMediaQuery(theme.breakpoints.down("md"));
  const [menu, setMenu] = useState<{ name: string; anchor: HTMLElement } | null>(null);
  const [search, setSearch] = useState("");
  const [visibleLimit, setVisibleLimit] = useState(100);
  const popupId = useId();
  const options = optionsFor(props);
  const matchesGroup = (option: Option, name: string) => name === "Filters"
    ? option.group !== groups[0] && option.group !== "Severity" : option.group === name;
  const menuOptions = options.filter(f => menu && matchesGroup(f, menu.name));
  if (menu && !menuOptions.length) setMenu(null);
  const matches = menuOptions.filter(f => [f.label, ...f.sections].join(" ").toLowerCase().includes(search.trim().toLowerCase()));

  const isNamespaceMenu = menu?.name === "Namespace" || menu?.name === "Filters";
  const popupWidth = isNamespaceMenu ? namespacePopupWidth(menuOptions.map(f => f.label), theme.typography.fontFamily, combined ? 148 : 124, 310) : 310;
  const firstNamespace = matches.find(option => option.group === "Namespace");

  function chooser(name: string) {
    const choices = options.filter(f => matchesGroup(f, name));
    if (!choices.length) return null;
    const active = choices.filter(f => selected.includes(f.id));
    const first = active[0];
    const label = first?.label === "All" && first.id !== "all" ? `${first.sections[0]}: All` : first?.label;
    return <AppButton key={name} size="small" variant="outlined" aria-haspopup="dialog"
      aria-expanded={menu?.name === name} aria-controls={menu?.name === name ? popupId : undefined}
      endIcon={<ArrowDropDownIcon />} sx={{ minWidth: 0, height: dropdownFieldHeight, justifyContent: "space-between" }}
      onClick={event => { setMenu({ name, anchor: event.currentTarget }); setSearch(""); setVisibleLimit(100); }}>
      <Box component="span" sx={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
        {name}{label && `: ${label}`}{active.length > 1 && ` +${active.length - 1}`}
      </Box>
    </AppButton>;
  }

  return <Box role="group" aria-label="Signal filters" sx={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 9rem), 1fr))", alignItems: "center", gap: 0.75, minWidth: 0 }}>
    <TextField size="small" label="Search signals" inputRef={props.searchInputRef} value={query} onChange={e => onQuery(e.target.value)}
      placeholder="name, kind, namespace..." sx={{ minWidth: 0, "& .MuiInputBase-root": { height: dropdownFieldHeight } }} />
    {chooser(groups[0])}
    {options.filter(f => f.group === "Severity").map(f => <AppButton variant="text" key={f.id} size="small"
      aria-label={`${f.label}: ${props.facetsStale ? "count unavailable" : f.count ?? "count unavailable"}`} aria-pressed={selected.includes(f.id)}
      sx={{ minWidth: 0, height: dropdownFieldHeight, p: 0, textTransform: "none", outline: selected.includes(f.id) ? "2px solid currentColor" : undefined }}
      onClick={() => onSelect(f.id)}>
      <ScopedCountChip sx={{ width: "100%", height: "100%", "&& .MuiChip-label, & .MuiChip-label > span": { width: "100%" }, "& .MuiChip-label > span > span:first-of-type": { flex: 1 } }} label={f.label.replace(/ severity$/i, "")} count={props.facetsStale ? "—" : f.count ?? "—"} color={tone(f)} />
    </AppButton>)}
    {(narrow ? ["Filters"] : [...groups.slice(1), "More filters"]).map(chooser)}
    <Popover open={Boolean(menu)} anchorEl={menu?.anchor} onClose={() => setMenu(null)}
      anchorOrigin={{ vertical: "bottom", horizontal: "left" }}
      slotProps={{ paper: { id: popupId, role: "dialog", "aria-label": menu?.name, sx: { p: 1, width: popupWidth, maxWidth: "calc(100vw - 32px)", maxHeight: "min(65vh, 440px)", overflowY: "auto" } } }}>
      {menu && <>
        {(menu.name === "Namespace" || menuOptions.length > 7 || search) && <TextField size="small" fullWidth label={`Search ${menu.name.toLowerCase()}`} value={search} onChange={e => { setSearch(e.target.value); setVisibleLimit(100); }} />}
        {matches.slice(0, visibleLimit).map(f => {
          const checked = selected.includes(f.id);
          const multi = combined && f.group !== groups[0];
          const tagColor = /^#[0-9a-f]{6}$/i.test(f.color || "") ? f.color : undefined;
          const description = f.sections.join(" · ");
          const namespace = f.group === "Namespace";
          const Icon = optionIcon(f);
          const setChoice = f.sections.length > 0 && (f.id === "namespace_recent:all" || f.id === "namespace_favourite:all");
          const count = props.facetsStale ? undefined : f.count;
          return <Fragment key={f.id}>
            {namespace && menu.name === "Filters" && f === firstNamespace &&
              <Typography variant="overline">Namespace</Typography>}
            <AppButton disabled={props.facetsStale && !checked && f.id !== "top" && f.id !== "all"} fullWidth size="small" aria-pressed={checked}
            aria-label={`${description ? `${description}: ` : ""}${f.label}${count !== undefined ? `, ${count}` : ""}`}
            sx={{ justifyContent: "flex-start", gap: 1, textTransform: "none", bgcolor: checked ? "action.selected" : undefined }}
            onClick={() => {
              const clearSingleZero = !combined && checked && f.count === 0 && f.group === "More filters";
              onSelect(clearSingleZero ? "all" : f.id);
              if (!multi) setMenu(null);
            }}>
            {multi && (checked ? <CheckBoxIcon fontSize="small" /> : <CheckBoxOutlineBlankIcon fontSize="small" />)}
              <Icon fontSize="small" titleAccess={namespace ? "Namespace" : description || f.group} sx={{ flexShrink: 0, color: tagColor || "text.secondary" }} />
              <Typography component="span" variant="body2" sx={{ flex: 1, minWidth: 0, textAlign: "left", overflowWrap: "anywhere", color: tone(f) === "default" ? "text.primary" : `var(--chip-${tone(f)}-fg)` }}>
                {setChoice ? `${description}: ${f.label}` : f.label}
              </Typography>
              {namespace && !setChoice && f.sections.includes(getDashboardSignalFilterCategoryPolicy("namespace_favourite").label) &&
                <StarIcon fontSize="small" titleAccess="Favourite namespace" />}
              {namespace && !setChoice && f.sections.includes(getDashboardSignalFilterCategoryPolicy("namespace_recent").label) &&
                <HistoryIcon fontSize="small" titleAccess="Recent namespace" />}
              <Typography component="span" variant="body2" sx={{ flexShrink: 0, fontVariantNumeric: "tabular-nums" }}>{count ?? "—"}</Typography>

          </AppButton></Fragment>;
        })}
        {matches.length > visibleLimit && <AppButton variant="text" fullWidth onClick={() => setVisibleLimit(n => n + 100)}>Show more ({matches.length - visibleLimit} remaining)</AppButton>}
        {!matches.length && <Typography variant="body2">No matching filters.</Typography>}
      </>}
    </Popover>
  </Box>;
}
