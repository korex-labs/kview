import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";

export function createActivityXterm() {
  const term = new Terminal({ fontSize: 12, convertEol: true, cursorBlink: true, scrollback: 2000 });
  const fitAddon = new FitAddon();
  term.loadAddon(fitAddon);
  return { term, fitAddon };
}
