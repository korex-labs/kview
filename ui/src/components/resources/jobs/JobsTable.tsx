import React, { useCallback, useState } from "react";
import { Chip } from "@mui/material";
import { GridColDef } from "@mui/x-data-grid";
import { apiGetWithContext } from "../../../api";
import { type ApiDataplaneListResponse, dataplaneListMetaFromResponse } from "../../../types/api";
import JobDrawer from "./JobDrawer";
import { fmtAge } from "../../../utils/format";
import { jobStatusChipColor } from "../../../utils/k8sUi";
import ResourceListPage from "../../shared/ResourceListPage";
import ResourceLiveControl from "../../shared/ResourceLiveControl";
import { useActiveContext } from "../../../activeContext";
import type { ListFetchReason } from "../../../utils/useListQuery";
import useResourceLive from "../../../utils/useResourceLive";
import useResourceLiveSnapshot from "../../../utils/useResourceLiveSnapshot";
import ListSignalChip from "../../shared/ListSignalChip";
import StatusChip from "../../shared/StatusChip";
import { dataplaneRevisionFetcher, defaultRevisionPollSec } from "../../../utils/dataplaneRevisionPoll";

import { jobDisplayStatus } from "./jobDisplayStatus";

type Job = {
  uid?: string;
  name: string;
  namespace: string;
  active: number;
  succeeded: number;
  failed: number;
  durationSec?: number;
  ageSec: number;
  status?: string;
  listStatus?: string;
  listSignalSeverity?: string;
  listSignalCount?: number;
};

type Row = Job & { id: string };
const getBulkTarget = (row: Row) => ({ name: row.name, namespace: row.namespace, uid: row.uid ?? "" });

const columns: GridColDef<Row>[] = [
  { field: "name", headerName: "Name", flex: 1, minWidth: 240 },
  {
    field: "listStatus",
    headerName: "Status",
    width: 140,
    renderCell: (p) => {
      const status = jobDisplayStatus(p.row);
      return <StatusChip label={status || "-"} color={jobStatusChipColor(status)} />;
    },
  },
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
  { field: "active", headerName: "Active", width: 110, type: "number" },
  { field: "succeeded", headerName: "Succeeded", width: 120, type: "number" },
  { field: "failed", headerName: "Failed attempts", width: 140, type: "number" },
  {
    field: "durationSec",
    headerName: "Duration",
    width: 130,
    type: "number",
    renderCell: (p) => {
      const val = Number(p.row?.durationSec);
      return val > 0 ? fmtAge(val, "table") : "-";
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

export default function JobsTable({ token, namespace }: { token: string; namespace: string }) {
  const activeContext = useActiveContext();
  const [liveEnabled, setLiveEnabled] = useState(false);
  const liveOptions = { token, contextName: activeContext, namespace, resource: "jobs" as const, enabled: liveEnabled };
  const live = useResourceLive(liveOptions);
  const { appliedRevision, onSnapshotRevision } = useResourceLiveSnapshot(liveOptions);
  const getRowInstance = useCallback((row: Row) => row.uid, []);
  const fetchRows = useCallback(async (contextName?: string, reason?: ListFetchReason, signal?: AbortSignal) => {
    // Ordinary automatic reads retain their existing cache policy.
    const intent = reason === "manual" ? "manual" : reason === "revision" ? "revision" : "";
    const res = await apiGetWithContext<ApiDataplaneListResponse<Job>>(
      `/api/namespaces/${encodeURIComponent(namespace)}/jobs${intent ? `?refresh=${intent}` : ""}`,
      token,
      contextName || "",
      { signal },
    );
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const items = res.items || [];
    return {
      rows: items.map((j) => ({ ...j, id: `${j.namespace}/${j.name}` })),
      dataplaneMeta: dataplaneListMetaFromResponse({ meta: res.meta, observed: res.observed }),
    };
  }, [token, namespace]);

  return (
    <ResourceListPage<Row>
      token={token}
      columns={columns}
      fetchRows={fetchRows}
      suspendPolling={liveEnabled}
      externalRevision={liveEnabled && live.update?.revision ? String(live.update.revision) : undefined}
      onSnapshotRevision={onSnapshotRevision}
      getRowInstance={getRowInstance}
      hideRefresh={liveEnabled}
      dataplaneMetaControl={
        <ResourceLiveControl enabled={liveEnabled} state={live.state} update={live.update}
          appliedRevision={appliedRevision} onToggle={() => setLiveEnabled(!liveEnabled)} />
      }
      dataplaneRevisionPoll={{
        fetchRevision: dataplaneRevisionFetcher(token, "jobs", namespace),
        pollSec: defaultRevisionPollSec,
      }}
      enabled={!!namespace}
      getBulkTarget={getBulkTarget}
      resourceKey="jobs"
      namespace={namespace}
      renderDrawer={({ selectedId, open, onClose }) => {
        const jobName = selectedId ? selectedId.split("/").slice(1).join("/") : null;
        return (
          <JobDrawer
            open={open}
            onClose={onClose}
            token={token}
            namespace={namespace}
            jobName={jobName}
          />
        );
      }}
    />
  );
}
