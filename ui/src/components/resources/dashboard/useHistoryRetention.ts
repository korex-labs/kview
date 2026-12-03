import { useCallback, useEffect, useState } from "react";
import { apiGetWithContext } from "../../../api";

// A save (including a global default edit) can affect any mounted context.
// The notification is an invalidation, never an authority for the new value.
export const historyPolicyChanged = "kview:history-policy-changed";

type Retention = 30 | 90 | "disabled" | "pending" | "unavailable";

// The dashboard mounts a fresh scope for each exact (context, token) pair.
export function useHistoryRetention(token: string, context: string) {
  const [retention, setRetention] = useState<Retention>("pending");
  const [generation, setGeneration] = useState(0);
  const reload = useCallback(() => {
    setRetention("pending");
    setGeneration(n => n + 1);
  }, []);
  useEffect(() => {
    if (!token || !context) return;
    const request = new AbortController();
    const invalidate = () => { request.abort(); reload(); };
    window.addEventListener(historyPolicyChanged, invalidate);
    void apiGetWithContext<{ context?: unknown; policy?: { enabled?: unknown; retentionDays?: unknown; signalHistory?: unknown }; signalHistoryCapability?: { available: boolean }; errorCode?: string }>(
      "/api/history/settings", token, context, { signal: request.signal },
    ).then(raw => {
      if (request.signal.aborted) return;
      const days = raw?.policy?.retentionDays;
      const policy = raw?.policy;
      setRetention(raw?.context === context && raw.errorCode !== "history_settings_unavailable" && policy && typeof policy.enabled === "boolean" && !("signalHistory" in policy) && raw.signalHistoryCapability?.available !== false && (days === 30 || days === 90)
        ? policy.enabled ? days : "disabled"
        : "unavailable");
    }).catch(() => { if (!request.signal.aborted) setRetention("unavailable"); });
    return () => { request.abort(); window.removeEventListener(historyPolicyChanged, invalidate); };
  }, [context, token, generation, reload]);
  return { retention, reload };
}
