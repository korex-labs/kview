import SettingsAddDialog from "../shared/SettingsAddDialog";
import DenseSelectField from "../../shared/DenseSelectField";
import React from "react";
import { Box, MenuItem, Typography } from "@mui/material";
import {
  newCustomCommandDefinition,
  type CustomCommandDefinition,
  type CustomCommandOutputType,
  type CustomCommandSafety,
  type KviewUserSettingsV2,
} from "../../../settings";
import { AppButton, AppIconButton } from "../../shared/AppActions";
import SettingsIcon from "../SettingsIcon";
import { FieldGroup, SettingField, SettingGrid, SettingRow, SettingSection } from "../shared";
import SettingsItemHeader, { SettingsSortCard, SettingsSortList } from "../shared/SettingsItemHeader";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutlineOutlined";
import { moveItemById } from "../shared/reorder";

type Props = {
  settings: KviewUserSettingsV2;
  setSettings: React.Dispatch<React.SetStateAction<KviewUserSettingsV2>>;
};

const settingsItemCardSx = {
  border: "1px solid var(--panel-border)",
  borderRadius: 2,
  p: 1.5,
  display: "flex",
  flexDirection: "column",
  gap: 1,
} as const;


function updateCustomCommands(
  settings: KviewUserSettingsV2,
  patch: Partial<KviewUserSettingsV2["customCommands"]>,
): KviewUserSettingsV2 {
  return { ...settings, customCommands: { ...settings.customCommands, ...patch } };
}

function updatePodDebug(
  settings: KviewUserSettingsV2,
  patch: Partial<KviewUserSettingsV2["podDebug"]>,
): KviewUserSettingsV2 {
  return { ...settings, podDebug: { ...settings.podDebug, ...patch } };
}

function commandPatternError(command: CustomCommandDefinition): string | null {
  if (!command.containerPattern.trim()) return null;
  try {
    new RegExp(command.containerPattern);
    return null;
  } catch (err) {
    return (err as Error).message || "Invalid regex.";
  }
}

function CommandFields({ command, onChange }: { command: CustomCommandDefinition; onChange: (patch: Partial<CustomCommandDefinition>) => void }) {
  const patternError = commandPatternError(command);
  return (
    <>
      <SettingRow label="Enabled" checked={command.enabled} onChange={(v) => onChange({ enabled: v })} />
      <SettingGrid variant="auto">
        <SettingField
          label="Name"
          value={command.name}
          onChange={(v) => onChange({ name: v })}
          hint="Shown in the container command menu."
        />
        <SettingField
          label="Container pattern"
          value={command.containerPattern}
          onChange={(v) => onChange({ containerPattern: v })}
          error={patternError ?? undefined}
          hint="Optional regex matched against the container name."
        />
        <SettingField
          label="Workdir"
          value={command.workdir}
          onChange={(v) => onChange({ workdir: v })}
          hint="Optional. Leave blank to use the container default."
        />
      </SettingGrid>
      <SettingField
        label="Command"
        required
        value={command.command}
        onChange={(v) => onChange({ command: v })}
        error={!command.command.trim() ? "Required" : undefined}
        hint="Executed with /bin/sh -lc inside the selected container."
      />
      <SettingGrid variant="auto">
        <SettingField label="Output type">
          <DenseSelectField
            fullWidth
            value={command.outputType}
            onChange={(e) => onChange({ outputType: e.target.value as CustomCommandOutputType })}
          >
            <MenuItem value="text">Free text</MenuItem>
            <MenuItem value="keyValue">Key-value</MenuItem>
            <MenuItem value="csv">CSV / delimited table</MenuItem>
            <MenuItem value="code">Code / JSON / YAML</MenuItem>
            <MenuItem value="file">File download</MenuItem>
          </DenseSelectField>
        </SettingField>
        <SettingField label="Safety" hint="Dangerous commands require typed confirmation before execution.">
          <DenseSelectField
            fullWidth
            value={command.safety}
            onChange={(e) => onChange({ safety: e.target.value as CustomCommandSafety })}
          >
            <MenuItem value="safe">Safe: simple confirmation</MenuItem>
            <MenuItem value="dangerous">Dangerous: typed confirmation</MenuItem>
          </DenseSelectField>
        </SettingField>
      </SettingGrid>
      {command.outputType === "code" && (
        <FieldGroup label="Code settings">
          <SettingField
            label="Code language"
            value={command.codeLanguage}
            onChange={(v) => onChange({ codeLanguage: v })}
            hint="Examples: json, yaml, php, shell. Leave blank to auto-detect."
          />
        </FieldGroup>
      )}
      {command.outputType === "file" && (
        <FieldGroup label="File settings">
          <SettingField
            label="File name"
            value={command.fileName}
            onChange={(v) => onChange({ fileName: v })}
            hint="Used for the downloaded output."
          />
          <SettingRow
            label="Compress with gzip"
            checked={command.compress}
            onChange={(v) => onChange({ compress: v })}
          />
        </FieldGroup>
      )}
    </>
  );
}

export default function PodToolsSettingsSection({ settings, setSettings }: Props) {
  const listId = React.useId();
  const itemIds = settings.customCommands.commands.map((item) => item.id);
  const [draft, setDraft] = React.useState<CustomCommandDefinition | null>(null);
  const setCommand = (index: number, patch: Partial<CustomCommandDefinition>) => {
    setSettings((prev) => {
      const commands = prev.customCommands.commands.map((command, i) =>
        i === index ? { ...command, ...patch } : command,
      );
      return updateCustomCommands(prev, { commands });
    });
  };

  const renderCommand = (command: CustomCommandDefinition, index: number) => {
    return (
      <SettingsSortCard key={command.id} listId={listId} itemId={command.id} sx={settingsItemCardSx}>
        <SettingsItemHeader title={command.name.trim() || command.command.trim().split("\n")[0] || "Custom command"} listId={listId} itemId={command.id} itemIds={itemIds}
          onMove={(from, to) => setSettings((prev) => updateCustomCommands(prev, {
            commands: moveItemById(prev.customCommands.commands, from, to),
          }))}>
          <AppIconButton label={`Remove command ${index + 1}`} tooltip={`Remove command ${index + 1}`} intent="destructive"
            onClick={() => setSettings((prev) => updateCustomCommands(prev, {
              commands: prev.customCommands.commands.filter((entry) => entry.id !== command.id),
            }))}>
            <DeleteOutlineIcon fontSize="inherit" />
          </AppIconButton>
        </SettingsItemHeader>
        <CommandFields command={command} onChange={(patch) => setCommand(index, patch)} />
      </SettingsSortCard>
    );
  };

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 3 }}>
      <SettingSection
        title="Pod Debug"
        icon={<SettingsIcon name="commands" />}
        hint="Defaults for ephemeral debug containers opened from Pod drawers. Kubernetes cannot remove an ephemeral container after it is added to a Pod."
      >
        <SettingRow
          label="Enable Pod Debug"
          checked={settings.podDebug.enabled}
          onChange={(enabled) => setSettings((prev) => updatePodDebug(prev, { enabled }))}
        />
        <SettingGrid variant="auto">
          <SettingField
            label="Default debug image"
            value={settings.podDebug.defaultImage}
            onChange={(defaultImage) => setSettings((prev) => updatePodDebug(prev, { defaultImage }))}
            hint="Use an organization-approved image with a shell. Avoid mutable latest tags."
          />
          <SettingField
            label="Default shell"
            value={settings.podDebug.defaultShell}
            onChange={(defaultShell) => setSettings((prev) => updatePodDebug(prev, { defaultShell }))}
            hint="Absolute path executed as the debug container's main process."
          />
        </SettingGrid>
      </SettingSection>
      <SettingSection
        title="Custom Commands"
        icon={<SettingsIcon name="commands" />}
        hint="Commands are stored in this browser profile and become available on matching Pod containers."
        actions={
          <AppButton
            intent="primary"
            onClick={() => setDraft({ ...newCustomCommandDefinition(), name: "" })}
          >
            Add command
          </AppButton>
        }
      >
        {draft && (
          <SettingsAddDialog
            title="Add command"
            disabled={!draft.command.trim() || Boolean(commandPatternError(draft))}
            onCancel={() => setDraft(null)}
            onAdd={() => {
              setSettings((prev) => updateCustomCommands(prev, { commands: [...prev.customCommands.commands, draft] }));
              setDraft(null);
            }}
          >
            <CommandFields command={draft} onChange={(patch) => setDraft({ ...draft, ...patch })} />
          </SettingsAddDialog>
        )}
        {settings.customCommands.commands.length === 0 ? (
          <Typography variant="body2" color="text.secondary">No custom commands are defined.</Typography>
        ) : <SettingsSortList>{settings.customCommands.commands.map(renderCommand)}</SettingsSortList>}
      </SettingSection>
    </Box>
  );
}
