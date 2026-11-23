// @vitest-environment jsdom
import React from "react";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ActiveContextProvider, useActiveContext } from "../../../activeContext";
import type { ApiResourceIdentity } from "../../../types/api";
import ScheduleBlockEvidence from "./ScheduleBlockEvidence";

vi.mock("../../shared/FocusedResourceMapDrawer", () => ({
  default: function MapTarget({ identity }: { identity: ApiResourceIdentity }) {
    return <output>{[useActiveContext(), identity.kind, identity.namespace, identity.name, identity.uid].join("/")}</output>;
  },
}));

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const now = 1_800_000_000;
const block = { jobName: "batch-run", jobUID: "job-id", jobStartedAt: now - 7200, missedScheduleAt: now - 1800,
  podName: "batch-worker", podUID: "pod-id", podReason: "ImagePullBackOff" };

it("compares four independent clocks and opens only the selected UID-bearing resource map", async () => {
  vi.spyOn(Date, "now").mockReturnValue(now * 1000);
  render(<ActiveContextProvider value="fixture-context"><ScheduleBlockEvidence block={block} namespace="fixture-ns"
    token="token" lastScheduleTime={now - 10800} lastSuccessfulTime={now - 86400} /></ActiveContextProvider>);
  for (const text of ["Job active past scheduled time", "2h ago", "30m ago", "3h ago", "1d ago", "ImagePullBackOff"]) {
    expect(screen.getByText(text)).toBeTruthy();
  }
  expect(screen.queryByRole("status")).toBeNull();
  fireEvent.click(screen.getByText("batch-run"));
  expect(await screen.findByText("fixture-context/Job/fixture-ns/batch-run/job-id")).toBeTruthy();
  fireEvent.click(screen.getByText("batch-worker"));
  expect(await screen.findByText("fixture-context/Pod/fixture-ns/batch-worker/pod-id")).toBeTruthy();
});

it.each([true, false, undefined])("labels the missed time according to missedScheduleBy=%s", (missedScheduleBy) => {
  render(<ScheduleBlockEvidence block={{ ...block, missedScheduleBy }} namespace="fixture-ns" token="token" />);
  expect(screen.getByText(missedScheduleBy ? "Scheduled time (estimated upper bound)" : "Scheduled time")).toBeTruthy();
  expect(screen.queryByText(missedScheduleBy ? "Scheduled time" : "Scheduled time (estimated upper bound)")).toBeNull();
});

it("never turns a Pod name alone into a link", () => {
  render(<ScheduleBlockEvidence block={{ ...block, podUID: undefined }} namespace="fixture-ns" token="token" />);
  expect(screen.getByText("batch-worker").closest('[role="button"],button')).toBeNull();
  expect(screen.getAllByRole("button")).toHaveLength(1);
});
