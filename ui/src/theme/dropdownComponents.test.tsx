// @vitest-environment jsdom
import { Autocomplete, Menu, MenuItem, TextField } from "@mui/material";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { ThemeProvider } from "./ThemeProvider";
import DenseSelectField from "../components/shared/DenseSelectField";

afterEach(cleanup);

it.each(["select", "menu", "autocomplete"])("applies row geometry to the portaled %s", kind => {
  const view = render(<ThemeProvider>{kind === "menu" ? <Menu open anchorEl={document.body}>
    <MenuItem selected>Pods</MenuItem>
  </Menu> : kind === "select" ? <DenseSelectField label="Resource" value="pods">
    <MenuItem value="pods">Pods</MenuItem>
  </DenseSelectField> : <Autocomplete options={["Pods"]} value="Pods" renderInput={params => <TextField {...params} label="Resource" />} />}</ThemeProvider>);
  if (kind !== "menu") fireEvent.keyDown(screen.getByRole("combobox", { name: "Resource" }), { key: "ArrowDown" });
  const list = screen.getByRole(kind === "menu" ? "menu" : "listbox");
  const row = within(list).getByRole(kind === "menu" ? "menuitem" : "option", { name: "Pods" });
  expect(view.container.contains(list)).toBe(false);
  expect(getComputedStyle(row).minHeight).toBe("30px");
  expect(getComputedStyle(row).paddingLeft).toBe("10px");
  if (kind !== "menu") expect(row.getAttribute("aria-selected")).toBe("true");
});
