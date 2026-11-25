import React, { useCallback } from "react";
import type { GridColDef } from "@mui/x-data-grid";
import { useActiveContext } from "../../../activeContext";
import ResourceListPage from "../../shared/ResourceListPage";
import type { ListFetchReason } from "../../../utils/useListQuery";
import StorageDrawer from "./StorageDrawer";
import { listStorage, type StorageItem, type StorageResource } from "./storageApi";

type Row = StorageItem & { id: string };
const name: GridColDef<Row> = { field: "name", headerName: "Name", flex: 1, minWidth: 170 };
const classColumns: GridColDef<Row>[] = [name,
  { field: "provisioner", headerName: "Provisioner", width: 210 },
  { field: "isDefault", headerName: "Default", type: "boolean" },
  { field: "volumeBindingMode", headerName: "Binding mode", width: 190 },
  { field: "reclaimPolicy", headerName: "Reclaim policy", width: 140 },
  { field: "allowVolumeExpansion", headerName: "Expansion", type: "boolean", renderCell: ({ value }) => value == null ? "—" : value ? "Yes" : "No" },
];
const attachmentColumns: GridColDef<Row>[] = [name,
  { field: "persistentVolumeName", headerName: "Persistent Volume", width: 190 },
  { field: "nodeName", headerName: "Node", width: 160 },
  { field: "attacher", headerName: "Attacher", width: 200 },
  { field: "attached", headerName: "Attached", type: "boolean" },
];
export default function StorageTable({ resource, token }: { resource: StorageResource; token: string }) {
  const context = useActiveContext();
  const fetchRows = useCallback(async (context?: string, _reason?: ListFetchReason, signal?: AbortSignal) => {
    const items = await listStorage(resource, token, context || "", signal);
    return { rows: items.map(item => ({ ...item, id: item.name })) };
  }, [token, resource]);
  return <ResourceListPage<Row> key={JSON.stringify([token, context, resource])} resourceKey={resource} token={token} namespace={null} skipEmptyAccessCheck fetchRows={fetchRows}
    columns={resource === "storageclasses" ? classColumns : attachmentColumns}
    renderDrawer={({ open, selectedId, selectedRow, onClose }) => open && selectedId &&
      <StorageDrawer open token={token} resource={resource} name={selectedId} uid={selectedRow?.uid} onClose={onClose} />} />;
}
