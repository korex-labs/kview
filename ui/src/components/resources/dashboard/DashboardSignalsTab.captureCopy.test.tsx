// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { DashboardCaptureCopyProvider } from "./dashboardCaptureCopy";
import DashboardSignalsTab from "./DashboardSignalsTab";

const original = "Choose a filter to narrow the list. Top priority is capped; category counts reflect matching cached-scope signals.";
const alternate = "Filter the list by category. Top priority shows a limited set; category totals count matching findings in cached data.";
const noop = vi.fn();
function signals(capture: boolean, threshold: number, note?: string) {
  // Only the two hint producers are under test; the table has no rows.
  const item = { signals: { note } } as ComponentProps<typeof DashboardSignalsTab>["item"];
  const tab = <DashboardSignalsTab token="preview" item={item} metricsUsable={false} podRestartThreshold={threshold}
    signalFilter="top" signalFilters={[]} combinedSignalFilters={false} onSignalFilterChange={noop}
    signalsQuery="" onSignalsQueryChange={noop} signalsSort="priority" onSignalsSortChange={noop}
    signalsPage={0} onSignalsPageChange={noop} signalsRowsPerPage={10} onSignalsRowsPerPageChange={noop}
    onInspect={noop} facetsStale={false} loading={false} />;
  return capture ? <DashboardCaptureCopyProvider value={true}>{tab}</DashboardCaptureCopyProvider> : tab;
}
afterEach(cleanup);

it.each([5, 37])("keeps restart threshold %i in both producer templates", threshold => {
  const view = render(signals(false, threshold));
  expect(screen.getByLabelText(`Pod restart, CrashLoopBackOff, image pull, and unschedulable signals in cached scope; restart threshold is ${threshold}.`)).toBeTruthy();
  view.rerender(signals(true, threshold));
  expect(screen.getByLabelText(`Pod restarts, crash loops, image pull failures, and scheduling failures in cached data. Restart threshold: ${threshold}.`)).toBeTruthy();
});

it.each(["Fixture-specific note.", original])("retains supplied note verbatim: %s", note => {
  const view = render(signals(false, 5, note));
  expect(screen.getByLabelText(note)).toBeTruthy();
  view.rerender(signals(true, 5, note));
  expect(screen.getByLabelText(note)).toBeTruthy();
  expect(screen.queryByLabelText(alternate)).toBeNull();
});

it.each([undefined, ""])('selects the static fallback only on the original falsy branch (%s)', note => {
  const view = render(signals(false, 5, note));
  expect(screen.getByLabelText(original)).toBeTruthy();
  view.rerender(signals(true, 5, note));
  expect(screen.getByLabelText(alternate)).toBeTruthy();
  expect(screen.queryByLabelText(original)).toBeNull();
});
