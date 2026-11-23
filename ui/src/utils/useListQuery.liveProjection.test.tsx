// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import useListQuery, { type ListFetchReason } from "./useListQuery";

vi.mock("../connectionState", () => ({ useConnectionState: () => ({ health: "healthy" }) }));
afterEach(() => { cleanup(); vi.useRealTimers(); });

it("rereads derived rows without a stream notification and retries a failed invalidation", async () => {
  vi.useFakeTimers();
  let evidence = "pending Pod";
  let marker = "1/2/3";
  const revision = vi.fn(async () => marker);
  const fetchItems = vi.fn(async (_reason: ListFetchReason) => ({ rows: [evidence], dataplaneMeta: { revision: "1" } }));
  const liveProjectionPoll = { revision, eligible: () => true };
  const ordinaryProbe = vi.fn();
  const { result, unmount } = renderHook(() => useListQuery({ refreshSec: 1, fetchItems, suspendPolling: true,
    fetchRevision: ordinaryProbe, revisionPollSec: 5, liveProjectionPoll }));
  const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  await act(async () => {});
  evidence = "Pod recovered"; // Already changed between initial load and first probe.
  await tick();
  expect(result.current.items).toEqual([evidence]);
  await tick();
  expect(fetchItems).toHaveBeenCalledTimes(2);
  marker = "1/4/3";
  evidence = "Job complete";
  fetchItems.mockRejectedValueOnce(new Error("temporarily unavailable"));
  await tick();
  expect(result.current.items).toEqual(["Pod recovered"]);
  await tick();
  expect(result.current.items).toEqual([evidence]);
  marker = "none";
  evidence = "expired";
  await tick();
  expect(result.current.items).toEqual([evidence]);
  expect(result.current.dataplaneMeta?.revision).toBe("1");
  expect(fetchItems.mock.calls.map(([reason]) => reason)).toEqual(["initial", "revision", "revision", "revision", "revision"]);
  expect(ordinaryProbe).not.toHaveBeenCalled();
  unmount();
  await tick();
  expect(revision).toHaveBeenCalledTimes(5);
});
