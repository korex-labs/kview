import React, { createContext, useCallback, useContext, useRef, useState } from "react";
import { Menu, MenuItem } from "@mui/material";
import TerminalIcon from "@mui/icons-material/Terminal";
import { AppIconButton } from "../shared/AppActions";
import { emitOpenTerminalSession } from "../../activityEvents";

export type LocalTerminal = { id: string; context: string; namespace: string; initialDraft?: string; number: number };
export const localLabel = (s: LocalTerminal) => `Local ${s.number} · ${s.context} / ${s.namespace || "default namespace"}`;
const Registry = createContext<{
  sessions: LocalTerminal[];
  create: (context: string, namespace: string, initialDraft?: string) => string;
  close: (id: string) => void;
}>({ sessions: [], create: () => { throw new Error("Missing terminal registry"); }, close: () => {} });
export const useLocalTerminals = () => useContext(Registry);

export function LocalTerminalProvider({ children }: { children: React.ReactNode }) {
  const [sessions, setSessions] = useState<LocalTerminal[]>([]);
  const counter = useRef(0);
  const close = useCallback((id: string) => setSessions(prev => prev.filter(s => s.id !== id)), []);
  return <Registry.Provider value={{ sessions, create(context, namespace, initialDraft) {
    const number = ++counter.current;
    const id = `local:${number}`;
    setSessions(prev => [...prev, { id, number, context, namespace, initialDraft }]);
    return id;
  }, close }}>{children}</Registry.Provider>;
}

export function LocalTerminalMenu({ context, namespace, onReveal, disabled }: {
  context: string; namespace: string; onReveal: () => void; disabled?: boolean;
}) {
  const registry = useLocalTerminals();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  function select(id: string) {
    setAnchor(null);
    onReveal();
    emitOpenTerminalSession({ sessionId: id });
  }
  return <>
    <AppIconButton label="Local terminals" tooltip="Local terminals" color="inherit" aria-haspopup="menu"
      aria-expanded={Boolean(anchor)} onClick={e => setAnchor(e.currentTarget)}><TerminalIcon fontSize="small" /></AppIconButton>
    <Menu anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)} slotProps={{ list: { "aria-label": "Local terminals" } }}>
      <MenuItem disabled={disabled || !context} onClick={() => select(registry.create(context, namespace))}>New Terminal</MenuItem>
      {registry.sessions.map(s => <MenuItem key={s.id} onClick={() => select(s.id)}>{localLabel(s)}</MenuItem>)}
    </Menu>
  </>;
}
