// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import ListStateOverlay from "./ListStateOverlay";

const connection = vi.hoisted(() => ({ health: "healthy" }));
vi.mock("../../connectionState", () => ({ useConnectionState: () => connection }));
vi.mock("@mui/x-data-grid", () => ({ GridOverlay: "div" }));
afterEach(() => { cleanup(); connection.health = "healthy"; });
const props = { resourceLabel: "Pods", emptyMessage: "No pods.", filter: "xyz", rowCount: 2, error: null };

it("offers a reset only for filtered rows", () => {
  const clear = vi.fn();
  const view = render(<ListStateOverlay {...props} onClearFilter={clear} />);
  const button = screen.getByRole("button", { name: "Clear filter" });
  const row = button.parentElement!;
  expect(row.firstElementChild).toBe(screen.getByText("No Pods match the current filter."));
  expect(getComputedStyle(row).display).toBe("flex");
  expect(getComputedStyle(row).alignItems).toBe("center");
  expect(getComputedStyle(row).flexWrap).toBe("wrap");
  fireEvent.click(button);
  expect(clear).toHaveBeenCalledTimes(1);
  view.rerender(<ListStateOverlay {...props} rowCount={0} onClearFilter={clear} />);
  expect(screen.getByText("No pods.")).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
});

it.each([401, 403, 500])("does not misreport HTTP %i as empty", status => {
  render(<ListStateOverlay {...props} error={{ status, message: "Request failed" }} accessDenied={status === 401} onClearFilter={vi.fn()} />);
  expect(screen.getByText(status === 401 ? /Unauthorized/ : status === 403 ? /Forbidden/ : /Request failed/)).toBeTruthy();
  expect(!!screen.queryByText(/cluster admin/)).toBe(status === 403);
  expect(screen.queryByRole("button")).toBeNull();
});

it("does not claim the list is empty when disconnected", () => {
  connection.health = "unhealthy";
  render(<ListStateOverlay {...props} rowCount={0} error={{ message: "network failed" }} />);
  expect(screen.getByText(/Connection lost/)).toBeTruthy();
  expect(screen.queryByText("No pods.")).toBeNull();
});
