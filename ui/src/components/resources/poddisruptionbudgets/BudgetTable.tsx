import React, { useCallback, useMemo, useState } from "react";
import type { GridColDef } from "@mui/x-data-grid";
import { useActiveContext } from "../../../activeContext";
import type { ListFetchReason } from "../../../utils/useListQuery";
import ResourceListPage from "../../shared/ResourceListPage";
import ResourceIdentityDrawer from "../../shared/ResourceIdentityDrawer";
import ResourceLinkChip from "../../shared/ResourceLinkChip";
import { BudgetSelector, BudgetStatus } from "./BudgetPresentation";
import BudgetDrawer from "./BudgetDrawer";
import { budgetResource, selectorText, statusCurrency, type Budget } from "./budgetApi";

import { namespaceBudgets } from "./namespaceBudgets";

type Row = Budget & { id: string; selectorText: string; currency: string };
function budgetColumns(openNamespace: (name: string) => void): GridColDef<Row>[] { return [
  { field: "name", headerName: "Name", minWidth: 160, flex: 1 },
  { field: "namespace", headerName: "Namespace", minWidth: 140, renderCell: ({ row }) =>
    <ResourceLinkChip label={row.namespace} onClick={event => { event.stopPropagation(); openNamespace(row.namespace); }} /> },
  { field: "minAvailable", headerName: "Min available", width: 115 },
  { field: "maxUnavailable", headerName: "Max unavailable", width: 135 },
  { field: "currentHealthy", headerName: "Current healthy", type: "number", width: 130 },
  { field: "desiredHealthy", headerName: "Desired healthy", type: "number", width: 130 },
  { field: "disruptionsAllowed", headerName: "Disruptions allowed", type: "number", width: 155 },
  { field: "currency", headerName: "Reported status", width: 140, renderCell: ({ row }) => <BudgetStatus item={row} /> },
  { field: "selectorText", headerName: "Selector", minWidth: 180, flex: 1, renderCell: ({ row }) => <BudgetSelector selector={row.selector} /> },
]; }
export default function BudgetTable({ token, namespace }: { token: string; namespace: string }) {
  const active = useActiveContext();
  return <BudgetList key={JSON.stringify([active, token, namespace])} token={token} namespace={namespace} />;
}
function BudgetList({ token, namespace }: { token: string; namespace: string }) {
  const [selectedNamespace, setNamespace] = useState<string>();
  const columns = useMemo(() => budgetColumns(setNamespace), []);
  const fetchRows = useCallback(async (context?: string, reason?: ListFetchReason, signal?: AbortSignal) => {
    const items = await namespaceBudgets({ context: context || "", token, namespace, signal }, reason !== "initial");
    return { rows: items.map(b => ({ ...b, id: b.name, selectorText: selectorText(b.selector), currency: statusCurrency(b) })) };
  }, [namespace, token]);
  return <><ResourceListPage<Row> enabled={!!namespace} token={token} namespace={namespace} resourceKey={budgetResource} skipEmptyAccessCheck columns={columns} fetchRows={fetchRows}
    renderDrawer={({ open, selectedId, selectedRow, onClose }) => open && selectedId && <BudgetDrawer open token={token} namespace={namespace} name={selectedId} uid={selectedRow?.uid} onClose={onClose} />} />
    {selectedNamespace && <ResourceIdentityDrawer token={token} identity={{ resource: "namespaces", name: selectedNamespace }} onClose={() => setNamespace(undefined)} />}
  </>;
}
