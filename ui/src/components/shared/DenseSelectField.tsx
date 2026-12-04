import { TextField, type TextFieldProps } from "@mui/material";

/** Single-value field; MUI owns labelling, listbox keyboard handling and focus return. */
export default function DenseSelectField(props: Omit<TextFieldProps, "select" | "size">) {
  return <TextField {...props} select size="small" />;
}
