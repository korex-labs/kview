import React from "react";
import ManageSearchIcon from "@mui/icons-material/ManageSearch";
import { useActiveContext } from "../../activeContext";
import { emitOpenTerminalSession } from "../../activityEvents";
import { useConnectionState } from "../../connectionState";
import { AppButton, AppIconButton } from "../shared/AppActions";
import { useLocalTerminals } from "./localTerminals";

// Validate original tokens, never trim or quote data into a command. Context is
// carried separately as an HTTP header, namespace separately in the request.
const label = /^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/;
function validLabel(value: string) {
  return value.length <= 63 && !/[^a-z0-9-]/.test(value) && label.test(value);
}
export function resourceDraft(kind: string, namespace?: string, name?: string) {
  if (kind !== "Pod" || typeof namespace !== "string" || !validLabel(namespace) ||
      typeof name !== "string" || name.length > 253 || !name.split(".").every(validLabel)) return null;
  return `k describe pod/${name}`;
}

export default function ResourceTerminalAction({ context, kind, namespace, name, compact, onOpen }: {
  context?: string; kind: string; namespace?: string; name?: string; compact?: boolean; onOpen?: () => void;
}) {
  const active = useActiveContext();
  const { health } = useConnectionState();
  const registry = useLocalTerminals();
  const draft = resourceDraft(kind, namespace, name);
  if (!draft || !namespace || !context || context !== active || context.trim() !== context ||
      /[^ -~]/.test(context) || health === "unhealthy") return null;
  const open = (event: React.MouseEvent) => {
    event.stopPropagation();
    const id = registry.create(context, namespace, draft);
    onOpen?.();
    emitOpenTerminalSession({ sessionId: id });
  };
  return compact ? <AppIconButton label="Describe in console" tooltip="Prepare a kubectl describe command in a new local console. Press Enter to run it." size="small" onClick={open}>
    <ManageSearchIcon fontSize="inherit" />
  </AppIconButton> : <AppButton tooltip="Prepare a kubectl describe command in a new local console. Press Enter to run it." startIcon={<ManageSearchIcon />} onClick={open}>Describe in console</AppButton>;
}
