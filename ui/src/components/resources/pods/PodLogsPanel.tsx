import type { ReactNode, Ref } from "react";
import { Alert, Box, Checkbox, FormControl, InputLabel, MenuItem, Select, TextField, Typography } from "@mui/material";
import PlayArrowIcon from "@mui/icons-material/PlayArrow";
import HistoryIcon from "@mui/icons-material/History";
import VerticalAlignBottomIcon from "@mui/icons-material/VerticalAlignBottom";
import DataObjectIcon from "@mui/icons-material/DataObject";
import WrapTextIcon from "@mui/icons-material/WrapText";
import { logLineOptions, type LogPreferences } from "../../../logPreferences";
import { drawerToolbarInsetSx } from "../../../theme/sxTokens";
import { AppButton, AppIconButton } from "../../shared/AppActions";
import type { TextRange } from "../../shared/textHighlights";
import SyntaxHighlighter from "../../shared/SyntaxHighlight";
import { TextViewerFrame, TEXT_VIEWER_TAIL_PADDING } from "../../shared/TextViewerFontControls";
import type { useTextViewerFontSize } from "../../shared/useTextViewerFontSize";
import { liveContainerLimit, type usePodLogStreams } from "./usePodLogStreams";

type PodLogsPanelProps = {
  selection: {
    logSources: { name: string; kind: string }[];
    selected: string[];
    sourceSlots: ReadonlyMap<string, number>;
    setSelected: (names: string[]) => void;
  };
  stream: {
    ready: boolean;
    previousLogs: boolean;
    following: boolean;
    notices: ReturnType<typeof usePodLogStreams>["notices"];
    onPreviousChange: (previous: boolean) => void;
    onToggleFollow: () => void;
    onRetry: (name: string) => void;
  };
  filter: {
    logsFilter: string;
    setLogsFilter: (value: string) => void;
    showLogContext: boolean;
    onToggleContext: () => void;
  };
  preferences: LogPreferences;
  updateLogPreferences: (patch: Partial<LogPreferences>) => void;
  viewer: {
    renderedLogs: { text: string; ranges: TextRange[] };
    logZoom: ReturnType<typeof useTextViewerFontSize>;
    logScrollRef: Ref<HTMLDivElement>;
  };
  exportAction: ReactNode;
};

export default function PodLogsPanel({
  selection, stream, filter, preferences, updateLogPreferences, viewer, exportAction,
}: PodLogsPanelProps) {
  const { logSources, selected, sourceSlots, setSelected } = selection;
  const { ready, previousLogs, following, notices, onPreviousChange, onToggleFollow, onRetry } = stream;
  const { logsFilter, setLogsFilter, showLogContext, onToggleContext } = filter;
  const { pretty, lines: lineLimit, wrap: wrapLines } = preferences;
  const { renderedLogs, logZoom, logScrollRef } = viewer;

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5, height: "100%" }}>
      <Box role="group" aria-label="Log controls" sx={{ ...drawerToolbarInsetSx, display: "flex", gap: 1, alignItems: "center", flexWrap: "wrap" }}>
        <Box sx={{ display: "flex", gap: 1, flex: "1 1 340px", minWidth: 0 }}>
          <FormControl size="small" sx={{ flex: "1 1 120px", minWidth: 90, maxWidth: 240 }}>
            <InputLabel id="container-label">Container</InputLabel>
            <Select
              labelId="container-label"
              label="Container"
              multiple value={selected}
              renderValue={names => names.join(", ")}
              onChange={e => {
                const values = typeof e.target.value === "string" ? e.target.value.split(",") : e.target.value;
                const next = values.includes("@all")
                  ? selected.length === logSources.length ? [] : logSources.map(s => s.name)
                  : values;
                if (next.length <= liveContainerLimit) setSelected(next);
              }}
            >
              <MenuItem value="@all" disabled={!logSources.length || logSources.length > liveContainerLimit}>
                Select all{logSources.length > liveContainerLimit ? ` (limit ${liveContainerLimit})` : ""}
              </MenuItem>
              {logSources.map(({ name, kind }) => (
                <MenuItem key={name} value={name} disabled={!selected.includes(name) && selected.length >= liveContainerLimit}>
                  <Checkbox checked={selected.includes(name)} tabIndex={-1} disableRipple />
                  <span style={selected.length > 1 && sourceSlots.has(name) ? { color: `var(--log-source-${sourceSlots.get(name)})` } : undefined}>{name}</span>{kind !== "regular" && ` (${kind})`}
                </MenuItem>
              ))}
            </Select>
          </FormControl>

          <FormControl size="small" sx={{ flex: "0 0 86px" }}>
            <InputLabel id="lines-label">Lines</InputLabel>
            <Select
              labelId="lines-label"
              label="Lines"
              value={lineLimit}
              onChange={(e) => updateLogPreferences({ lines: Number(e.target.value) })}
            >
              {logLineOptions.map((n) => (
                <MenuItem key={n} value={n}>
                  {n}
                </MenuItem>
              ))}
            </Select>
          </FormControl>

          <TextField
            size="small"
            label="Filter"
            value={logsFilter}
            onChange={(e) => setLogsFilter(e.target.value)}
            sx={{ flex: "2 1 130px", minWidth: 80 }}
          />
        </Box>
        <Box sx={{ display: "flex", gap: 0.5, flexShrink: 0, alignItems: "center",
          "& .MuiIconButton-root": { width: 34, height: 34, borderRadius: 1 },
          '& [aria-pressed="true"]': { bgcolor: "action.selected", color: "primary.main" },
          "& .Mui-focusVisible": { outline: "2px solid", outlineColor: "primary.main", outlineOffset: 2 },
        }}>
          <AppIconButton label="Match context" tooltip="Show up to 3 lines before and after each match"
            disabled={!logsFilter.trim()} aria-pressed={Boolean(logsFilter.trim()) && showLogContext}
            onClick={onToggleContext}>
            <Box component="span" sx={{ fontSize: "0.85rem", fontWeight: 600 }}>±3</Box>
          </AppIconButton>
          <Box role="group" aria-label="Log source" sx={{ display: "flex", border: 1, borderColor: "divider", borderRadius: 1 }}>
            <AppIconButton label="Current" tooltip="Current container logs" aria-pressed={!previousLogs}
              onClick={() => { if (previousLogs) { onPreviousChange(false); } }}>
              <PlayArrowIcon fontSize="small" />
            </AppIconButton>
            <AppIconButton label="History" tooltip="Previous container logs" aria-pressed={previousLogs}
              onClick={() => { if (!previousLogs) { onPreviousChange(true); } }}>
              <HistoryIcon fontSize="small" />
            </AppIconButton>
          </Box>
          <AppIconButton label="Follow" tooltip={previousLogs ? "Follow is unavailable for previous logs" : "Follow current logs"}
            aria-pressed={following} disabled={previousLogs || !selected.length || !ready}
            onClick={onToggleFollow}>
            <VerticalAlignBottomIcon fontSize="small" />
          </AppIconButton>
          <AppIconButton label="Pretty JSON" tooltip="Pretty-print JSON" aria-pressed={pretty} onClick={() => updateLogPreferences({ pretty: !pretty })}>
            <DataObjectIcon fontSize="small" />
          </AppIconButton>
          <AppIconButton label="Wrap" tooltip="Wrap lines" aria-pressed={wrapLines} onClick={() => updateLogPreferences({ wrap: !wrapLines })}>
            <WrapTextIcon fontSize="small" />
          </AppIconButton>
          {exportAction}
        </Box>
      </Box>

      {!selected.length && <Typography>Select a container to view logs.</Typography>}
      {[...notices].map(([name, notice]) => (
        <Alert key={name} severity={notice.severity} variant="outlined" sx={{ alignItems: "center" }}
          action={<AppButton onClick={() => onRetry(name)} disabled={!ready}>Retry</AppButton>}>
          {selected.length > 1 && `${name}: `}{notice.message}
        </Alert>
      ))}

      <TextViewerFrame zoom={logZoom}>
        <Box
          ref={logScrollRef}
          sx={{
            minHeight: 0,
            pb: TEXT_VIEWER_TAIL_PADDING,
            "& mark": { bgcolor: "warning.light", color: "warning.contrastText", textShadow: "none" },
            border: "1px solid var(--code-border)",
            borderRadius: 2,
            overflow: "auto",
            flexGrow: 1,
            backgroundColor: "var(--code-bg)",
            color: "var(--code-text)",
          }}
        >
          <SyntaxHighlighter
            key={`${pretty}-${wrapLines}`}
            language={pretty ? "json" : "text"}
            appearance="prism"
            highlightRanges={renderedLogs.ranges}
            wrapLongLines={wrapLines}
            customStyle={{
              margin: 0,
              fontSize: logZoom.fontSize,
              background: "transparent",
              whiteSpace: wrapLines ? "pre-wrap" : "pre",
              color: "var(--code-text)",
            }}
            codeTagProps={{
              style: {
                whiteSpace: wrapLines ? "pre-wrap" : "pre",
                color: "var(--code-text)",
              },
            }}
          >
            {renderedLogs.text}
          </SyntaxHighlighter>
        </Box>
      </TextViewerFrame>
    </Box>
  );
}
