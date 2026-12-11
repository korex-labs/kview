import { useId, type ReactNode } from "react";
import { Dialog, DialogActions, DialogContent, DialogTitle } from "@mui/material";
import { DialogActionButton } from "../../shared/AppActions";

type Props = {
  title: string;
  children: ReactNode;
  onCancel: () => void;
  onAdd: () => void;
  disabled?: boolean;
};

export default function SettingsAddDialog({ title, children, onCancel, onAdd, disabled }: Props) {
  const titleId = useId();
  return (
    <Dialog open onClose={onCancel} aria-labelledby={titleId} fullWidth maxWidth="md" scroll="paper">
      <DialogTitle id={titleId}>{title}</DialogTitle>
      <DialogContent dividers sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
        {children}
      </DialogContent>
      <DialogActions>
        <DialogActionButton action="cancel" size="medium" onClick={onCancel}>Cancel</DialogActionButton>
        <DialogActionButton action="primary" size="medium" disabled={disabled} onClick={onAdd}>Add</DialogActionButton>
      </DialogActions>
    </Dialog>
  );
}
