import React, { useCallback, useMemo, useState } from "react";
import { Chip, Tooltip } from "@mui/material";
import { GridColDef } from "@mui/x-data-grid";
import { apiGetWithContext } from "../../../api";
import { type ApiDataplaneListResponse, dataplaneListMetaFromResponse } from "../../../types/api";
import CronJobDrawer from "./CronJobDrawer";
import { fmtAge, fmtTimeAgo } from "../../../utils/format";
import { statusChipColor } from "../../../utils/k8sUi";
import ResourceListPage from "../../shared/ResourceListPage";
import ResourceLiveControl from "../../shared/ResourceLiveControl";
import { useActiveContext } from "../../../activeContext";
import type { ListFetchReason } from "../../../utils/useListQuery";
import useResourceLive from "../../../utils/useResourceLive";
import useResourceLiveSnapshot from "../../../utils/useResourceLiveSnapshot";
import ListSignalChip from "../../shared/ListSignalChip";
import StatusChip from "../../shared/StatusChip";
import { dataplaneRevisionFetcher, defaultRevisionPollSec } from "../../../utils/dataplaneRevisionPoll";

import { cronJobStatus, type CronJobState } from "./cronJobStatus";

type CronJob = CronJobState & {
  uid?: string;
  name: string;
  namespace: string;
  schedule: string;
  scheduleHint?: string;
  lastScheduleTime?: number;
  lastSuccessfulTime?: number;
  ageSec: number;
  lastEvent?: {
    type: string;
    reason: string;
    lastSeen: number;
  };
  listStatus?: string;
  listSignalSeverity?: string;
  listSignalCount?: number;
};

type Row = CronJob & { id: string };
const getBulkTarget = (row: Row) => ({ name: row.name, namespace: row.namespace, uid: row.uid ?? "" });

const columns: GridColDef<Row>[] = [
  { field: "name", headerName: "Name", flex: 1, minWidth: 240 },
  {
    field: "listSignalSeverity",
    headerName: "Signal",
    width: 130,
    renderCell: (p) => {
      const severity = p.row.listSignalSeverity;
      return <ListSignalChip severity={severity} count={p.row.listSignalCount} />;
    },
    sortable: false,
  },
  {
    field: "listStatus",
    headerName: "Status",
    width: 165,
    renderCell: (p) => {
      const status = String(p.row.listStatus || "");
      if (p.row.active > 0 && !p.row.suspend) {
        return <Chip size="small" label={status} color={status === "Schedule overdue" ? "warning" : "success"} />;
      }
      return <StatusChip label={status} color={statusChipColor(status)} />;
    },
  },
  {
    field: "scheduleHint",
    headerName: "Schedule",
    flex: 1,
    minWidth: 220,
    renderCell: (p) => {
      const schedule = String(p.row.schedule || "");
      const hint = String(p.row.scheduleHint || "");
      if (!hint && !schedule) return "-";
      return (
        <Tooltip title={schedule || "-"}>
          <span>{hint || schedule}</span>
        </Tooltip>
      );
    },
  },
  {
    field: "suspend",
    headerName: "Suspend",
    width: 120,
    renderCell: (p) => {
      const val = p.row?.suspend;
      if (val === undefined || val === null) return "-";
      const suspended = Boolean(val);
      return (
        <StatusChip label={suspended ? "Yes" : "No"} color={suspended ? "warning" : "default"} />
      );
    },
  },
  { field: "active", headerName: "Active", width: 110, type: "number" },
  {
    field: "lastScheduleTime",
    headerName: "Last Schedule",
    width: 180,
    renderCell: (p) => {
      const ts = Number(p.row?.lastScheduleTime);
      return ts > 0 ? fmtTimeAgo(ts) : "-";
    },
  },
  {
    field: "lastSuccessfulTime",
    headerName: "Last Success",
    width: 180,
    renderCell: (p) => {
      const ts = Number(p.row?.lastSuccessfulTime);
      return ts > 0 ? fmtTimeAgo(ts) : "-";
    },
  },
  {
    field: "ageSec",
    headerName: "Age",
    width: 130,
    type: "number",
    renderCell: (p) => fmtAge(Number(p.row?.ageSec), "table"),
  },
];

export default function CronJobsTable({
  token,
  namespace,
}: {
  token: string;
  namespace: string;
}) {
  const activeContext = useActiveContext();
  const [liveEnabled, setLiveEnabled] = useState(false);
  const liveOptions = { token, contextName: activeContext, namespace, resource: "cronjobs" as const, enabled: liveEnabled };
  const live = useResourceLive(liveOptions);
  const { appliedRevision, onSnapshotRevision } = useResourceLiveSnapshot(liveOptions);
  const liveProjectionPoll = useMemo(() => ({
    eligible: (row: Row) => !row.suspend && row.active === 1,
    revision: async (signal: AbortSignal) => {
      const q = new URLSearchParams({ kind: "cronjobs", namespace });
      const res = await apiGetWithContext<{ projectionRevision?: string }>(
        `/api/dataplane/revision?${q}`, token, activeContext, { signal },
      );
      return res.projectionRevision ?? "unknown";
    },
  }), [token, activeContext, namespace]);
  const getRowInstance = useCallback((row: Row) => row.uid, []);
  const fetchRows = useCallback(async (contextName?: string, reason?: ListFetchReason, signal?: AbortSignal) => {
    // Ordinary automatic reads retain their existing cache policy.
    const intent = reason === "manual" ? "manual" : reason === "revision" ? "revision" : "";
    const res = await apiGetWithContext<ApiDataplaneListResponse<CronJob>>(
      `/api/namespaces/${encodeURIComponent(namespace)}/cronjobs${intent ? `?refresh=${intent}` : ""}`,
      token,
      contextName || "",
      { signal },
    );
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const items = res.items || [];
    return {
      rows: items.map((cj) => ({ ...cj, listStatus: cronJobStatus(cj), id: `${cj.namespace}/${cj.name}` })),
      dataplaneMeta: dataplaneListMetaFromResponse({ meta: res.meta, observed: res.observed }),
    };
  }, [token, namespace]);

  return (
    <ResourceListPage<Row>
      token={token}
      columns={columns}
      fetchRows={fetchRows}
      liveProjectionPoll={liveEnabled && activeContext ? liveProjectionPoll : undefined}
      suspendPolling={liveEnabled}
      externalRevision={liveEnabled && live.update?.revision ? String(live.update.revision) : undefined}
      onSnapshotRevision={onSnapshotRevision}
      getRowInstance={getRowInstance}
      hideRefresh={liveEnabled}
      dataplaneMetaControl={
        <ResourceLiveControl enabled={liveEnabled} state={live.state} update={live.update}
          appliedRevision={appliedRevision} onToggle={() => setLiveEnabled(!liveEnabled)}
          description="Resource status only; Kubernetes Events are not streamed." />
      }
      dataplaneRevisionPoll={{
        fetchRevision: dataplaneRevisionFetcher(token, "cronjobs", namespace),
        pollSec: defaultRevisionPollSec,
      }}
      enabled={!!namespace}
      getBulkTarget={getBulkTarget}
      resourceKey="cronjobs"
      namespace={namespace}
      renderDrawer={({ selectedId, open, onClose }) => {
        const cronJobName = selectedId ? selectedId.split("/").slice(1).join("/") : null;
        return (
          <CronJobDrawer
            open={open}
            onClose={onClose}
            token={token}
            namespace={namespace}
            cronJobName={cronJobName}
          />
        );
      }}
    />
  );
}
