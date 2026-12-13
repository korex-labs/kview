import { plainLine } from "./localTerminalOutput";
import { commandTooLong } from "./runLocalCommandLimits";

const maxHistory = 100;

// Draft and cursor count code points. Only completion uses UTF-16 offsets.
type Line = { draft: readonly string[]; cursor: number };
type Editor = Line & { history: readonly string[]; index: number; saved?: Line };

export function createEditor(line = "", history: readonly string[] = []): Editor {
  const draft = Array.from(line);
  return { draft, cursor: draft.length, history, index: history.length };
}

export function afterSubmit({ history }: Editor, line: string): Editor {
  if (line.trim() && history[history.length - 1] !== line) {
    history = [...history, line].slice(-maxHistory);
  }
  return createEditor("", history);
}

function recall(state: Editor, direction: number): Editor {
  const { history, index, draft, cursor } = state;
  const next = Math.max(0, Math.min(history.length, index + direction));
  if (next === index) return state;
  const saved = state.saved ?? { draft, cursor };
  if (next === history.length) return { ...saved, history, index: next };
  const recalled = Array.from(history[next]);
  return { draft: recalled, cursor: recalled.length, history, index: next, saved };
}

export function completionOffset({ draft, cursor }: Editor) {
  return draft.slice(0, cursor).join("").length;
}

export function applyCompletion(state: Editor, line: string, offset: number): Editor | "rejected" {
  const next = plainLine(line);
  if (commandTooLong(next)) return "rejected";
  const cursor = Array.from(plainLine(line.slice(0, offset))).length;
  return { ...state, draft: Array.from(next), cursor };
}

export function editLine(state: Editor, data: string, running: boolean): Editor | "ignored" | "close" | "rejected" {
  const { draft, cursor } = state;
  switch (data) {
    case "\x1b[A": return running ? state : recall(state, -1);
    case "\x1b[B": return running ? state : recall(state, 1);
    case "\x1b[D": return { ...state, cursor: Math.max(0, cursor - 1) };
    case "\x1b[C": return { ...state, cursor: Math.min(draft.length, cursor + 1) };
    case "\x01": case "\x1b[H": return { ...state, cursor: 0 };
    case "\x05": case "\x1b[F": return { ...state, cursor: draft.length };
    case "\x7f": case "\b":
      if (!cursor) return state;
      return { ...state, draft: draft.slice(0, cursor - 1).concat(draft.slice(cursor)), cursor: cursor - 1 };
    case "\x04": case "\x1b[3~":
      if (data === "\x04") {
        if (running) return "ignored";
        if (!draft.length) return "close";
      }
      return { ...state, draft: draft.slice(0, cursor).concat(draft.slice(cursor + 1)) };
    default: {
      if (data.startsWith("\x1b[200~") && data.endsWith("\x1b[201~")) data = data.slice(6, -6);
      else if (data.startsWith("\x1b")) return "ignored";
      const insert = plainLine(data);
      const before = draft.slice(0, cursor);
      const after = draft.slice(cursor);
      if (commandTooLong(before.join("") + insert + after.join(""))) return "rejected";
      const chars = Array.from(insert);
      return { ...state, draft: before.concat(chars, after), cursor: cursor + chars.length };
    }
  }
}
