import { shellFooterHeight } from "./layout/shellMetrics";
import React, { useEffect, useMemo, useState } from "react";
import {
  Box,
  Chip,
  Drawer,
  FormControl,
  InputLabel,
  MenuItem,
  Select,
  Typography,
  TextField,
  List,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Divider,
  Autocomplete,
  useTheme,
} from "@mui/material";
import HistoryIcon from "@mui/icons-material/History";
import KeyboardArrowDownIcon from "@mui/icons-material/KeyboardArrowDown";
import KeyboardArrowRightIcon from "@mui/icons-material/KeyboardArrowRight";
import StarIcon from "@mui/icons-material/Star";
import StarBorderIcon from "@mui/icons-material/StarBorder";
import { namespacePopupWidth } from "../theme/namespacePopupWidth";
import { sortNamespaces, type Section } from "../state";
import ResourceIcon from "./icons/resources/ResourceIcon";
import { getResourceIcon, getResourceLabel, isClusterScopedSection, sidebarGroups } from "../utils/k8sResources";
import {
  getLatestReleaseWithCache,
  isUpdateAvailable,
  RELEASE_CHECK_INTERVAL_MS,
  type LatestRelease,
} from "../releaseCheck";
import { AppIconButton } from "./shared/AppActions";
import { sideRailIconSx, sideRailListItemSx, sideRailListTextSx, sideRailWidth } from "./shared/sideRail";

type Props = {
  contexts: Array<{ name: string }>;
  activeContext: string;
  onSelectContext: (name: string) => void;

  namespaces: string[];
  namespace: string;
  onSelectNamespace: (ns: string) => void;
  onOpenNamespaceSelector?: () => void;
  nsLimited: boolean;
  // Loading/failure is not an RBAC restriction, but still permits known namespace entry.
  namespaceInventoryUnavailable?: boolean;

  favourites: string[];
  recentNamespaces?: string[];
  recentSections?: Section[];
  collapsedGroups?: Record<string, boolean>;
  smartNamespaceSorting?: boolean;
  recentMenuEnabled?: boolean;
  recentMenuLimit?: number;
  onToggleFavourite: (ns: string) => void;
  onToggleGroup: (groupId: string) => void;

  section: Section;
  onSelectSection: (s: Section) => void;
  token?: string;
  buildVersion?: string;
  releaseChecksEnabled?: boolean;
};

export default function Sidebar(props: Props) {
  const [nsInput, setNsInput] = useState("");
  const [latestRelease, setLatestRelease] = useState<LatestRelease | null>(null);
  const isClusterScoped = isClusterScopedSection(props.section);
  const currentVersion = props.buildVersion || "dev";

  const { typography } = useTheme();
  const popupWidth = useMemo(() => namespacePopupWidth(props.namespaces, typography.fontFamily, 76, sideRailWidth - 32), [props.namespaces, typography.fontFamily]);
  const favSet = useMemo(() => new Set(props.favourites), [props.favourites]);

  const sortedNamespaces = useMemo(() => {
    return sortNamespaces(
      props.namespaces,
      props.favourites,
      props.recentNamespaces || [],
      Boolean(props.smartNamespaceSorting),
    );
  }, [props.favourites, props.namespaces, props.recentNamespaces, props.smartNamespaceSorting]);

  useEffect(() => {
    if (!props.releaseChecksEnabled) {
      setLatestRelease(null);
      return;
    }
    // Dev/hash builds also check; only the update notice requires comparable versions.

    let cancelled = false;
    const controller = new AbortController();

    const checkLatestRelease = async () => {
      try {
        const release = await getLatestReleaseWithCache(controller.signal, props.token || "");
        if (!cancelled) setLatestRelease(release);
      } catch {
        if (!cancelled) setLatestRelease(null);
      }
    };

    void checkLatestRelease();
    const id = window.setInterval(checkLatestRelease, RELEASE_CHECK_INTERVAL_MS);
    return () => {
      cancelled = true;
      controller.abort();
      window.clearInterval(id);
    };
  }, [props.releaseChecksEnabled, props.token]);

  const updateAvailable = latestRelease
    ? isUpdateAvailable(currentVersion, latestRelease.latestTag)
    : false;
  const updateRelease = updateAvailable ? latestRelease : null;
  const recentItems = useMemo(() => {
    if (!props.recentMenuEnabled) return [];
    return (props.recentSections || []).slice(0, Math.max(0, props.recentMenuLimit || 0));
  }, [props.recentMenuEnabled, props.recentMenuLimit, props.recentSections]);

  const visibleGroups = [
    ...(recentItems.length
      ? [
          {
            id: "recent",
            label: "Recent",
            icon: <HistoryIcon sx={{ fontSize: 14 }} />,
            items: recentItems,
          },
        ]
      : []),
    ...sidebarGroups.map((group) => ({
      ...group,
      icon: <ResourceIcon name={group.icon} size={14} />,
    })),
  ];

  return (
    <Drawer
      variant="permanent"
      sx={{
        width: sideRailWidth,
        flexShrink: 0,
        [`& .MuiDrawer-paper`]: { width: sideRailWidth, boxSizing: "border-box", pt: 10, px: 2 },
      }}
    >
      <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5, height: "100%", minHeight: 0 }}>
        <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
          <FormControl fullWidth size="small">
            <InputLabel id="ctx-label">Context</InputLabel>
            <Select
              labelId="ctx-label"
              label="Context"
              value={props.activeContext || ""}
              onChange={(e) => props.onSelectContext(String(e.target.value))}
            >
              {props.contexts.map((c) => (
                <MenuItem key={c.name} value={c.name}>
                  {c.name}
                </MenuItem>
              ))}
            </Select>
          </FormControl>

          {isClusterScoped ? (
            <TextField
              size="small"
              label="Namespace"
              value="-"
              disabled
              helperText="Cluster-scoped resource"
            />
          ) : !props.nsLimited ? (
            <Autocomplete
              freeSolo={props.namespaceInventoryUnavailable}
              onOpen={props.onOpenNamespaceSelector}
              size="small"
              slotProps={{ popper: { placement: "bottom-start", style: {
                width: popupWidth, maxWidth: "calc(100vw - 32px)",
              } } }}
              options={sortedNamespaces}
              value={props.namespace || null}
              inputValue={nsInput}
              onInputChange={(_, v) => setNsInput(v)}
              onChange={(_, v) => props.onSelectNamespace(v || "")}
              renderInput={(params) => <TextField {...params} label="Namespace" />}
              renderOption={(optionProps, option) => {
                const isFav = favSet.has(option);
                return (
                  <li {...optionProps} key={option} style={{ display: "flex", alignItems: "center" }}>
                    <Box sx={{ flex: "1 1 auto", minWidth: 0, overflowWrap: "anywhere" }}>{option}</Box>
                    <AppIconButton
                      tooltip={isFav ? `Remove ${option} from favourites` : `Add ${option} to favourites`}
                      label={isFav ? `Remove ${option} from favourites` : `Add ${option} to favourites`}
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        props.onToggleFavourite(option);
                      }}
                    >
                      {isFav ? <StarIcon fontSize="small" /> : <StarBorderIcon fontSize="small" />}
                    </AppIconButton>
                  </li>
                );
              }}
              filterOptions={(opts, state) => {
                const q = state.inputValue.trim().toLowerCase();
                if (!q) return opts;
                return opts.filter((n) => n.toLowerCase().includes(q));
              }}
            />
          ) : (
            <TextField
              size="small"
              label="Namespace (manual)"
              value={props.namespace}
              onChange={(e) => props.onSelectNamespace(e.target.value)}
              helperText="Namespace list is unavailable. Type it manually."
            />
          )}

          <Divider sx={{ my: 0.25 }} />
        </Box>

        <Box className="kview-native-scrollbar" sx={{ flex: 1, minHeight: 0, overflowY: "auto", pr: 0.5 }}>
          {visibleGroups.map((group, index) => {
            const collapsed = Boolean(props.collapsedGroups?.[group.id]);
            return (
            <Box key={group.id}>
              <Box
                onDoubleClick={() => props.onToggleGroup(group.id)}
                sx={{
                  display: "flex",
                  alignItems: "center",
                  gap: 0.75,
                  mb: 0.25,
                  userSelect: "none",
                }}
              >
                {group.icon}
                <Typography
                  variant="overline"
                  color="text.secondary"
                  sx={{ lineHeight: 1.5, flex: 1, minWidth: 0 }}
                >
                  {group.label}
                </Typography>
                <AppIconButton
                  tooltip={collapsed ? `Expand ${group.label}` : `Collapse ${group.label}`}
                  label={collapsed ? `Expand ${group.label}` : `Collapse ${group.label}`}
                  onClick={() => props.onToggleGroup(group.id)}
                  sx={{ width: 24, height: 24, color: "text.secondary" }}
                >
                  {collapsed ? <KeyboardArrowRightIcon fontSize="inherit" /> : <KeyboardArrowDownIcon fontSize="inherit" />}
                </AppIconButton>
              </Box>
              {!collapsed ? (
                <List dense disablePadding>
                  {group.items.map((item) => (
                    <ListItemButton
                      key={item}
                      data-testid={`nav-${item}`}
                      selected={props.section === item}
                      onClick={() => props.onSelectSection(item)}
                      sx={sideRailListItemSx}
                    >
                      <ListItemIcon sx={sideRailIconSx(props.section === item)}>
                        <ResourceIcon name={getResourceIcon(item)} size={17} />
                      </ListItemIcon>
                      <ListItemText
                        primary={getResourceLabel(item)}
                        slotProps={{ primary: { variant: "body2" } }}
                        sx={sideRailListTextSx}
                      />
                    </ListItemButton>
                  ))}
                </List>
              ) : null}
              {index < visibleGroups.length - 1 ? <Divider sx={{ my: 0.5 }} /> : null}
            </Box>
          );
          })}
        </Box>

        <Box sx={{ height: shellFooterHeight, boxSizing: "border-box", flexShrink: 0, display: "flex", alignItems: "center", gap: 1, mx: -2, px: 2, borderTop: "1px solid var(--border-subtle)" }}>
          <Typography variant="caption" color="text.secondary" sx={{ display: "block" }}>
            kview {currentVersion}
          </Typography>
          {updateRelease ? (
            <Chip
              component="a"
              href={updateRelease.latestUrl}
              target="_blank"
              rel="noreferrer"
              clickable
              size="small"
              color="warning"
              variant="outlined"
              label={`Update ${updateRelease.latestTag}`}
              sx={{ ml: "auto", minWidth: 0 }}
            />
          ) : null}
        </Box>
      </Box>
    </Drawer>
  );
}
