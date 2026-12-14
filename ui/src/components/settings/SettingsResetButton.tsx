import { useId, useState } from "react";
import { Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle } from "@mui/material";
import { AppButton, DialogActionButton } from "../shared/AppActions";

type Props = { context?: string; busy?: boolean; onConfirm: () => void };

export default function SettingsResetButton({ context, busy, onConfirm }: Props) {
  const [open, setOpen] = useState(false);
  const description = useId();
  const memory = context !== undefined;
  const disabled = !!busy || (memory && !context);
  const close = () => setOpen(false);
  return <>
    <AppButton intent="warning" variant={memory ? "outlined" : "contained"} disabled={disabled} onClick={() => setOpen(true)}>
      {busy ? "Resetting…" : memory ? "Reset context memory" : "Reset to defaults"}
    </AppButton>
    <Dialog open={open} onClose={close} fullWidth maxWidth="xs" aria-describedby={description}>
      <DialogTitle>{memory ? "Reset context memory?" : "Reset settings to defaults?"}</DialogTitle>
      <DialogContent dividers>
        <DialogContentText id={description} sx={{ overflowWrap: "anywhere" }}>
          {memory
            ? `This deletes all local signal memory for ${context}. Kubernetes resources and saved investigations are not affected.`
            : "This replaces your local settings, including saved operator profiles. Export a full profile first if you want to restore them later."}
        </DialogContentText>
      </DialogContent>
      <DialogActions>
        <DialogActionButton action="cancel" autoFocus onClick={close}>Cancel</DialogActionButton>
        <DialogActionButton action="destructive" disabled={disabled} onClick={() => { close(); onConfirm(); }}>
          {memory ? "Reset context memory" : "Reset to defaults"}
        </DialogActionButton>
      </DialogActions>
    </Dialog>
  </>;
}
