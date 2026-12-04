import React, { useCallback } from "react";
import type { GridColDef } from "@mui/x-data-grid";
import { useActiveContext } from "../../../activeContext";
import type { ListFetchReason } from "../../../utils/useListQuery";
import ResourceListPage from "../../shared/ResourceListPage";
import InspectionDrawer from "./InspectionDrawer";
import { listInspection, route, type ControlResource, type InspectionItem } from "./inspectionApi";

type Row = InspectionItem & { id: string };
const name: GridColDef<Row> = { field: "name", headerName: "Name", minWidth: 220, flex: 1 };
const apiColumns: GridColDef<Row>[] = [name,
  { field: "group", headerName: "Group", width: 170 }, { field: "version", headerName: "Version", width: 100 },
  { field: "available", headerName: "Available", width: 110, renderCell: ({ row }) => row.available || "Unknown" },
  { field: "routing", headerName: "Routing", width: 220, valueGetter: (_value, row) => route(row) },
];
const webhookColumns: GridColDef<Row>[] = [name, { field: "webhookCount", headerName: "Webhooks", type: "number", width: 110 }];
export default function ControlPlaneTable({ resource, token }: { resource: ControlResource; token: string }) {
  const context = useActiveContext();
  const fetchRows = useCallback(async (scope?: string, _reason?: ListFetchReason, signal?: AbortSignal) => {
    const items = await listInspection(resource, token, scope || "", signal);
    return { rows: items.map(item => ({ ...item, id: item.name })) };
  }, [resource, token]);
  return <ResourceListPage<Row> key={JSON.stringify([context, token, resource])} resourceKey={resource} token={token} namespace={null}
    skipEmptyAccessCheck fetchRows={fetchRows} columns={resource === "apiservices" ? apiColumns : webhookColumns}
    renderDrawer={({ open, selectedId, selectedRow, onClose }) => open && selectedId &&
      <InspectionDrawer open resource={resource} token={token} name={selectedId} uid={selectedRow?.uid} onClose={onClose} />} />;
}
