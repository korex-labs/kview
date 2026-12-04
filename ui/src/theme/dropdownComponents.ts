import type { Components, Theme } from "@mui/material/styles";

export const dropdownFieldHeight = 40;

// Apply at the popup slots, not the field: the list is normally portaled.
const optionRow = (theme: Theme) => ({
  minHeight: 30,
  padding: "2px 10px",
  fontSize: "0.875rem",
  '&.Mui-selected, &[aria-selected="true"]': { backgroundColor: theme.palette.action.selected },
  "&:hover, &.Mui-focused": { backgroundColor: theme.palette.action.hover },
  "&.Mui-focusVisible, &:focus-visible": { outline: `2px solid ${theme.palette.primary.main}`, outlineOffset: -2 },
  "& .MuiCheckbox-root": { paddingBlock: 2 },
  "& .MuiListItemText-root": { marginBlock: 0 },
});

export const dropdownComponents: Components<Theme> = {
  MuiMenu: { styleOverrides: { list: { paddingBlock: 4 } } },
  MuiMenuItem: { styleOverrides: { root: ({ theme }) => ({ "&&": optionRow(theme) }) } },
  MuiAutocomplete: { styleOverrides: { listbox: ({ theme }) => ({
    paddingBlock: 4,
    "&& .MuiAutocomplete-option": optionRow(theme),
  }) } },
};
