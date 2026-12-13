import { expect, it } from "vitest";
import { afterSubmit, applyCompletion, completionOffset, createEditor, editLine } from "./localTerminalEditor";

function edit(state: ReturnType<typeof createEditor>, data: string, running = false) {
  const next = editLine(state, data, running);
  if (typeof next === "string") throw new Error(next);
  return next;
}

it("edits by code point and converts UTF-16 offsets in both completion directions", () => {
  const line = edit(createEditor("🐈s"), "\x1b[D");
  expect(line.cursor).toBe(1);
  expect(completionOffset(line)).toBe(2);
  const next = applyCompletion(line, "🐈cat\ts", 6);
  if (next === "rejected") throw new Error(next);
  expect(next.cursor).toBe(5);
  expect(edit(next, "x").draft.join("")).toBe("🐈cat xs");
  expect(edit(line, "\x7f")).toEqual({ ...createEditor("s"), cursor: 0 });
});

it("keeps typeahead editable but blocks recall and Ctrl+D while running", () => {
  const start = afterSubmit(createEditor("watch"), "watch");
  expect(editLine(start, "\x04", true)).toBe("ignored");
  const line = edit(edit(start, "ac", true), "\x1b[D", true);
  expect(editLine(line, "\x04", true)).toBe("ignored");
  expect(edit(line, "\x1b[A", true)).toEqual(line);
  expect(edit(line, "b", true).draft.join("")).toBe("abc");
  expect(edit(line, "\x1b[3~", true).draft.join("")).toBe("a");
});

it("requests close only on an empty idle Ctrl+D, otherwise deletes under the cursor", () => {
  expect(editLine(createEditor(), "\x04", false)).toBe("close");
  const end = createEditor("a🐈");
  expect(edit(end, "\x04")).toEqual(end);
  expect(edit(edit(end, "\x1b[D"), "\x04")).toEqual(createEditor("a"));
});

it("restores the original insertion point after editing recalled history", () => {
  const line = edit(createEditor("🐈s", ["first", "last"]), "\x1b[D");
  const recalled = edit(line, "\x1b[A");
  const changed = edit(recalled, "!");
  expect(recalled.draft.join("")).toBe("last");
  expect(edit(changed, "\x1b[B")).toEqual(line);
  expect(edit(edit(changed, "\x1b[A"), "\x1b[B")).toEqual(recalled);
});

it("bounds history and skips blanks and adjacent duplicates only", () => {
  let editor = createEditor();
  for (let i = 0; i <= 100; i++) editor = afterSubmit(editor, String(i));
  for (const line of ["100", " ", "99"]) editor = afterSubmit(editor, line);
  expect(editor.history).toHaveLength(100);
  expect(editor.history[0]).toBe("2");
  expect(editor.history.slice(-3)).toEqual(["99", "100", "99"]);
  expect(editor.index).toBe(100);
});

it("rejects the whole edit one byte over the UTF-8 limit without losing recall state", () => {
  const original = createEditor("draft", ["a🌿"]);
  const line = edit(edit(original, "\x1b[A"), "\x1b[D");
  const middle = "界".repeat(2729);
  const paste = (text: string) => `\x1b[200~${text}\x1b[201~`;
  expect(editLine(line, paste(middle + "\n"), false)).toBe("rejected");
  expect(applyCompletion(line, `a${middle}x🌿`, 2)).toBe("rejected");
  const exact = edit(line, paste(middle));
  expect(exact.draft.join("")).toBe(`a${middle}🌿`);
  expect(applyCompletion(line, `a${middle}🌿`, 1 + middle.length)).toEqual(exact);
  expect(edit(exact, "\x1b[B")).toEqual(original);
});
