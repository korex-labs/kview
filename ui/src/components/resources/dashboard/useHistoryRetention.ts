import { useCallback, useEffect, useState } from "react";
import { apiGetWithContext } from "../../../api";

// A save (including a global default edit) can affect any mounted context.
// The notification is an invalidation, never an authority for the new value.
export const historyPolicyChanged = "kview:history-policy-changed";

type Retention = 30 | 90 | "disabled" | "pending" | "unavailable";

// The dashboard mounts a fresh scope for each exact (context, token) pair.
export function useHistoryRetention(token: string, context: string, active: boolean) {
  const [retention, setRetention] = useState<Retention>("pending");
  const [policy, setPolicy] = useState({ key: "", revision: 0 });
  const [generation, setGeneration] = useState(0);
  const reload = useCallback(() => {
    setRetention("pending");
    setGeneration(n => n + 1);
  }, []);
  useEffect(() => {
    // A policy may also be edited outside this dashboard. Keep the candidate
    // snapshot in memory, but do not reveal it until the return check agrees.
    if (!active) { setRetention("pending"); return; }
    if (!token || !context) return;
    const request = new AbortController();
    void apiGetWithContext<{ context?: unknown; globalRevision?: unknown; policy?: { enabled?: unknown; retentionDays?: unknown; signalHistory?: unknown }; signalHistoryCapability?: { available: boolean }; errorCode?: string }>(
      "/api/history/settings", token, context, { signal: request.signal },
    ).then(raw => {
      if (request.signal.aborted) return;
      const days = raw?.policy?.retentionDays;
      const policy = raw?.policy;
      const key = JSON.stringify([raw?.context, raw?.globalRevision, policy, raw?.errorCode, raw?.signalHistoryCapability?.available]);
      setPolicy(old => old.key === key ? old : { key, revision: old.key ? old.revision + 1 : old.revision });
      setRetention(raw?.context === context && raw.errorCode !== "history_settings_unavailable" && policy && typeof policy.enabled === "boolean" && !("signalHistory" in policy) && raw.signalHistoryCapability?.available !== false && (days === 30 || days === 90)
        ? policy.enabled ? days : "disabled"
        : "unavailable");
    }).catch(() => {
      if (request.signal.aborted) return;
      setPolicy(old => ({ key: "", revision: old.revision + 1 }));
      setRetention("unavailable");
    });
    return () => request.abort();
  }, [context, token, generation, active]);
  return { retention, policyRevision: policy.revision, reload };
}
