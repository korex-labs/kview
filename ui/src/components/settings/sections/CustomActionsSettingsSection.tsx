import SettingsAddDialog from "../shared/SettingsAddDialog";
import DenseSelectField from "../../shared/DenseSelectField";
import React from "react";
import { Box, MenuItem, TextField, Typography } from "@mui/material";
import {
  customActionResourceKeys,
  newCustomActionDefinition,
  type CustomActionDefinition,
  type CustomActionKind,
  type CustomActionPatchType,
  type CustomActionTarget,
  type CustomCommandSafety,
  type KviewUserSettingsV2,
} from "../../../settings";
import { getResourceLabel, type ListResourceKey } from "../../../utils/k8sResources";
import { AppButton, AppIconButton } from "../../shared/AppActions";
import SettingsIcon from "../SettingsIcon";
import {
  FieldGroup,
  SettingField,
  SettingGrid,
  SettingRow,
  SettingSection,
  SettingsMultiSelect,
  type SettingsMultiSelectOption,
} from "../shared";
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


function resourceMultiSelectOptions(keys: readonly ListResourceKey[]): Array<SettingsMultiSelectOption<ListResourceKey>> {
  return keys.map((key) => ({ value: key, label: getResourceLabel(key) }));
}

function updateCustomActions(
  settings: KviewUserSettingsV2,
  patch: Partial<KviewUserSettingsV2["customActions"]>,
): KviewUserSettingsV2 {
  return { ...settings, customActions: { ...settings.customActions, ...patch } };
}

function actionPatternError(action: CustomActionDefinition): string | null {
  if (!action.containerPattern.trim()) return null;
  try {
    new RegExp(action.containerPattern);
    return null;
  } catch (err) {
    return (err as Error).message || "Invalid regex.";
  }
}

function actionPatchError(action: CustomActionDefinition): string | null {
  if (action.action !== "patch") return null;
  if (!action.patchBody.trim()) return "Required";
  try {
    JSON.parse(action.patchBody);
    return null;
  } catch (err) {
    return (err as Error).message || "Invalid JSON patch body.";
  }
}

function actionFieldErrors(action: CustomActionDefinition) {
  return {
    resources: action.resources.length ? undefined : "Required",
    key: action.action !== "patch" && action.target === "env" && !action.key.trim() ? "Required" : undefined,
    value: action.action === "set" && !action.runtimeValue && !action.value.trim() ? "Required" : undefined,
    patch: actionPatchError(action),
    pattern: action.action === "patch" ? null : actionPatternError(action),
  };
}

function ActionFields({ action, onChange }: { action: CustomActionDefinition; onChange: (patch: Partial<CustomActionDefinition>) => void }) {
  const errors = actionFieldErrors(action);
  return (
    <>
      <SettingRow label="Enabled" checked={action.enabled} onChange={(v) => onChange({ enabled: v })} />
      <SettingGrid variant="auto">
        <SettingField label="Name" value={action.name} onChange={(v) => onChange({ name: v })} />
        <SettingField label="Action">
          <DenseSelectField
            fullWidth
            value={action.action}
            onChange={(e) => {
              const nextAction = e.target.value as CustomActionKind;
              onChange({
                action: nextAction,
                ...(nextAction === "unset" && action.target === "image" ? { target: "env" as const } : {}),
              });
            }}
          >
            <MenuItem value="set">Set</MenuItem>
            <MenuItem value="unset">Unset</MenuItem>
            <MenuItem value="patch">Patch</MenuItem>
          </DenseSelectField>
        </SettingField>
        <SettingField label="Safety" hint="Dangerous actions require typed confirmation before execution.">
          <DenseSelectField
            fullWidth
            value={action.safety}
            onChange={(e) => onChange({ safety: e.target.value as CustomCommandSafety })}
          >
            <MenuItem value="safe">Safe: simple confirmation</MenuItem>
            <MenuItem value="dangerous">Dangerous: typed confirmation</MenuItem>
          </DenseSelectField>
        </SettingField>
      </SettingGrid>
      <SettingsMultiSelect<ListResourceKey>
        id={`action-resources-${action.id}`}
        label="Resources"
        error={errors.resources}
        value={action.resources}
        options={resourceMultiSelectOptions(customActionResourceKeys)}
        onChange={(resources) => onChange({ resources })}
        emptyLabel="No resources selected"
      />
      {action.action === "patch" ? (
        <FieldGroup label="Patch settings">
          <Box sx={{ maxWidth: 240 }}>
            <SettingField label="Patch type">
              <DenseSelectField
                fullWidth
                value={action.patchType}
                onChange={(e) => onChange({ patchType: e.target.value as CustomActionPatchType })}
              >
                <MenuItem value="merge">Merge patch</MenuItem>
                <MenuItem value="json">JSON patch</MenuItem>
              </DenseSelectField>
            </SettingField>
          </Box>
          <SettingField
            label="Patch body JSON"
            hint="Use JSON. JSON patch expects an array of operations; merge patch expects an object."
          >
            <TextField
              size="small"
              value={action.patchBody}
              onChange={(e) => onChange({ patchBody: e.target.value })}
              error={Boolean(errors.patch)}
              helperText={errors.patch}
              multiline
              minRows={8}
              fullWidth
              slotProps={{ input: { sx: { fontFamily: "monospace", fontSize: "0.85rem" } } }}
            />
          </SettingField>
        </FieldGroup>
      ) : (
        <FieldGroup label="Target settings">
          <SettingGrid variant="auto">
            <SettingField label="Target">
              <DenseSelectField
                fullWidth
                value={action.target}
                onChange={(e) => onChange({ target: e.target.value as CustomActionTarget })}
              >
                <MenuItem value="env">Environment variable</MenuItem>
                <MenuItem value="image" disabled={action.action === "unset"}>Container image</MenuItem>
              </DenseSelectField>
            </SettingField>
            {action.target === "env" && (
              <SettingField label="Env key" error={errors.key} value={action.key} onChange={(v) => onChange({ key: v })} />
            )}
            <SettingField
              label="Container pattern"
              value={action.containerPattern}
              onChange={(v) => onChange({ containerPattern: v })}
              error={errors.pattern ?? undefined}
              hint="Optional regex. Leave blank for all containers."
            />
          </SettingGrid>
          {action.action === "set" && (
            <>
              <SettingField
                label={action.target === "image" ? "Image" : "Value"}
                value={action.value}
                onChange={(v) => onChange({ value: v })}
                error={errors.value}
                disabled={action.runtimeValue}
              />
              <SettingRow
                label="Ask at runtime"
                hint="If enabled, the user is prompted for the actual value during action execution."
                checked={action.runtimeValue}
                onChange={(v) => onChange({ runtimeValue: v })}
              />
            </>
          )}
        </FieldGroup>
      )}
    </>
  );
}

export default function CustomActionsSettingsSection({ settings, setSettings }: Props) {
  const listId = React.useId();
  const itemIds = settings.customActions.actions.map((item) => item.id);
  const [draft, setDraft] = React.useState<CustomActionDefinition | null>(null);
  const setAction = (index: number, patch: Partial<CustomActionDefinition>) => {
    setSettings((prev) => {
      const actions = prev.customActions.actions.map((action, i) =>
        i === index ? { ...action, ...patch } : action,
      );
      return updateCustomActions(prev, { actions });
    });
  };

  const renderAction = (action: CustomActionDefinition, index: number) => {
    return (
      <SettingsSortCard key={action.id} listId={listId} itemId={action.id} sx={settingsItemCardSx}>
        <SettingsItemHeader title={action.name.trim() || (action.action === "patch" ? `${action.patchType} patch` : [action.action, action.target, action.key].filter(Boolean).join(" · "))} listId={listId} itemId={action.id} itemIds={itemIds}
          onMove={(from, to) => setSettings((prev) => updateCustomActions(prev, {
            actions: moveItemById(prev.customActions.actions, from, to),
          }))}>
          <AppIconButton label={`Remove action ${index + 1}`} tooltip={`Remove action ${index + 1}`} intent="destructive"
            onClick={() => setSettings((prev) => updateCustomActions(prev, {
              actions: prev.customActions.actions.filter((entry) => entry.id !== action.id),
            }))}>
            <DeleteOutlineIcon fontSize="inherit" />
          </AppIconButton>
        </SettingsItemHeader>
        <ActionFields action={action} onChange={(patch) => setAction(index, patch)} />
      </SettingsSortCard>
    );
  };

  return (
    <SettingSection
      title="Custom Actions"
      icon={<SettingsIcon name="actions" />}
      hint="Custom actions are browser-local presets for patch-capable workload resources."
      actions={
        <AppButton
          intent="primary"
          onClick={() => setDraft({ ...newCustomActionDefinition(), name: "", patchBody: "" })}
        >
          Add action
        </AppButton>
      }
    >
      {draft && (
        <SettingsAddDialog
          title="Add action"
          disabled={Object.values(actionFieldErrors(draft)).some(Boolean)}
          onCancel={() => setDraft(null)}
          onAdd={() => {
            setSettings((prev) => updateCustomActions(prev, { actions: [...prev.customActions.actions, draft] }));
            setDraft(null);
          }}
        >
          <ActionFields action={draft} onChange={(patch) => setDraft({ ...draft, ...patch })} />
        </SettingsAddDialog>
      )}
      {settings.customActions.actions.length === 0 ? (
        <Typography variant="body2" color="text.secondary">No custom actions are defined.</Typography>
      ) : <SettingsSortList>{settings.customActions.actions.map(renderAction)}</SettingsSortList>}
    </SettingSection>
  );
}
