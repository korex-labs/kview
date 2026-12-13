import { afterEach, expect, it, vi } from "vitest";
import { runLocalCommand } from "./runLocalCommand";

const bytes = (s: string) => new TextEncoder().encode(s);
const session = { id: "fixture", number: 1, context: "fixture", namespace: "ns" };
function stream(chunks: Uint8Array[], append = vi.fn(), signal = new AbortController().signal) {
  vi.stubGlobal("fetch", async () => ({ ok: true, body: new ReadableStream({ start(c) {
    for (const chunk of chunks) c.enqueue(chunk);
    c.close();
  } }) }));
  return runLocalCommand(session, "fixture", "k get pods -o json", signal, append);
}
afterEach(() => vi.unstubAllGlobals());

it("posts an exact escaped command intact but rejects one extra byte before fetch", async () => {
  const fetcher = vi.fn(async (_url: string, _init: RequestInit) => new Response('{"type":"exit","code":0}'));
  vi.stubGlobal("fetch", fetcher);
  const line = '"\\'.repeat(4096);
  const run = (input: string) => runLocalCommand(session, "fixture", input, new AbortController().signal, vi.fn());
  expect(await run(line)).toBe(0);
  const body = String(fetcher.mock.calls[0][1].body);
  expect(bytes(body).length).toBeGreaterThan(16384);
  expect(JSON.parse(body).line).toBe(line);
  await expect(run("🌿".repeat(2048) + "x")).rejects.toThrow("8192 UTF-8 bytes");
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("consumes split UTF-8 then a coalesced read larger than the frame limit, including exit", async () => {
  const text = "🌿\n<&\"".repeat(8000);
  const frame = JSON.stringify({ type: "stdout", text }) + "\n";
  const wire = bytes(frame.repeat(32) + '{"type":"stderr","text":"end"}\n{"type":"exit","code":7}');
  const split = wire.indexOf(0xf0) + 1;
  const append = vi.fn();
  expect(await stream([wire.slice(0, split), wire.slice(split)], append)).toBe(7);
  expect(append.mock.calls).toEqual([...Array(32).fill([text, "stdout"]), ["end", "stderr"]]);
});

it.each(["", "\n"])("bounds even multibyte frames before parsing (delimiter %j)", async end => {
  const raw = bytes(JSON.stringify({ type: "stdout", text: "界".repeat(350000) }) + end);
  await expect(stream([raw.slice(0, 100), raw.slice(100)])).rejects.toThrow("Output frame too large");
});

it("requires exit and honors abort between frames in one read", async () => {
  const frame = '{"type":"stdout","text":"ok"}\n';
  await expect(stream([bytes(frame)])).rejects.toThrow("before exit");
  const controller = new AbortController();
  const append = vi.fn(() => controller.abort());
  await expect(stream([bytes(frame.repeat(2) + '{"type":"exit","code":0}\n')], append, controller.signal)).rejects.toThrow("Interrupted");
  expect(append).toHaveBeenCalledTimes(1);
});
