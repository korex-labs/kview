import { describe, expect, it } from "vitest";
import { JobDebugOutput } from "./jobDebugOutput";

describe("Job Debug output", () => {
  it("keeps the gap visible after eviction and retains terminal state", () => {
    const output = new JobDebugOutput();
    output.push(JSON.stringify({ type: "status", reason: "OutputOmitted", timestamp: 1 }));
    expect(output.snapshot().omitted).toBe(true);
    for (let i = 0; i < 2048; i++) output.push(JSON.stringify({ type: "pod", timestamp: i }));
    output.push(JSON.stringify({ type: "status", phase: "stopped", timestamp: 2048 }));
    const view = output.snapshot();
    expect(view.records).toHaveLength(2048);
    expect(view.records[0].timestamp).toBe(1);
    expect(view.omitted).toBe(true);
    expect(view.phase).toBe("stopped");
  });

  it("evicts by UTF-8 frame bytes before hitting the row limit", () => {
    const output = new JobDebugOutput();
    const frame = JSON.stringify({ type: "log", timestamp: 1, line: "я".repeat(32768) });
    for (let i = 0; i < 63; i++) output.push(frame);
    expect(output.snapshot().omitted).toBe(false);
    output.push(frame);
    expect(output.snapshot().omitted).toBe(true);
    expect(output.snapshot().records).toHaveLength(63);
  });
});
