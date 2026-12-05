// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { ThemeProvider, createTheme } from "@mui/material/styles";
import { afterEach, expect, it, vi } from "vitest";
import HeaderLogo from "./HeaderLogo";
import base from "../assets/logo.svg";
import mimosa from "../assets/seasonal/mimosa.svg";
import cap from "../assets/seasonal/christmas.svg";

afterEach(() => vi.useRealTimers());

it.each(["light", "dark"] as const)("keeps the original 42px mark across midnight and opt-out in %s", (mode) => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 14, 23, 59, 59));
  const theme = createTheme({ palette: { mode } });
  const logo = (seasonal: boolean) => <ThemeProvider theme={theme}><HeaderLogo seasonal={seasonal} /></ThemeProvider>;
  const { container, rerender, unmount } = render(logo(true));
  const images = () => Array.from(container.querySelectorAll("img"));
  expect(images().map(img => img.getAttribute("src"))).toEqual([base]);
  act(() => vi.advanceTimersByTime(1000));
  expect(images().map(img => img.getAttribute("src"))).toEqual([base, cap]);
  for (const img of images()) expect([img.width, img.height]).toEqual([42, 42]);
  rerender(logo(false));
  expect(images().map(img => img.getAttribute("src"))).toEqual([base]);
  unmount();
  // Flush short-lived tooltip/theme work; a leaked daily refresh would remain.
  act(() => vi.advanceTimersByTime(1000));
  expect(vi.getTimerCount()).toBe(0);
});

it("explains the birthday on hover and has no holiday tooltip when disabled", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2027, 1, 13));
  const view = render(<HeaderLogo seasonal />);
  fireEvent.mouseOver(screen.getByRole("img", { name: /kview’s birthday/ }));
  await act(async () => vi.advanceTimersByTime(500));
  expect(screen.getByRole("tooltip").textContent).toContain("v1.0.0");
  view.rerender(<HeaderLogo seasonal={false} />);
  expect(screen.queryByRole("tooltip")).toBeNull();
  view.unmount();
});

it("removes the mimosa at the next local midnight even on a short DST day", () => {
  vi.useFakeTimers();
  const start = new Date(2026, 2, 8);
  const nextMidnight = new Date(2026, 2, 9);
  vi.setSystemTime(start);
  const { container, unmount } = render(<HeaderLogo seasonal />);
  const sources = () => Array.from(container.querySelectorAll("img"), img => img.getAttribute("src"));
  act(() => vi.advanceTimersByTime(nextMidnight.getTime() - start.getTime() - 1));
  expect(sources()).toEqual([base, mimosa]);
  act(() => vi.advanceTimersByTime(1));
  expect(sources()).toEqual([base]);
  unmount();
});
