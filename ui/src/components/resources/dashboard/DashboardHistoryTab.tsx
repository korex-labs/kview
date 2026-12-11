import React, { useEffect, useState, useSyncExternalStore } from "react";
import { historyPolicyChanged } from "./useHistoryRetention";
import SignalHistoryPanel, { type SignalHistoryProps } from "./SignalHistoryPanel";

function subscribeVisibility(notify: () => void) {
  document.addEventListener("visibilitychange", notify);
  return () => document.removeEventListener("visibilitychange", notify);
}
const visible = () => document.visibilityState !== "hidden";
export default function DashboardHistoryTab({ token, context, active, ...selection }: SignalHistoryProps) {
  const pageVisible = useSyncExternalStore(subscribeVisibility, visible);
  const [policyRevision, setPolicyRevision] = useState(0);
  useEffect(() => {
    const invalidate = () => setPolicyRevision(n => n + 1);
    window.addEventListener(historyPolicyChanged, invalidate);
    return () => window.removeEventListener(historyPolicyChanged, invalidate);
  }, []);
  return <SignalHistoryPanel key={JSON.stringify([context, token, policyRevision])} active={active && pageVisible} token={token} context={context} {...selection} />;
}
