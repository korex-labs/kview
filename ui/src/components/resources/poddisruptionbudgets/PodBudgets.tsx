import { AppButton } from "../../shared/AppActions";
import React, { useEffect, useState } from "react";
import Section from "../../shared/Section";
import ErrorState from "../../shared/ErrorState";
import EmptyState from "../../shared/EmptyState";
import { Box, CircularProgress, Table, TableBody, TableCell, TableHead, TableRow, Typography } from "@mui/material";
import { useActiveContext } from "../../../activeContext";
import ResourceLinkChip from "../../shared/ResourceLinkChip";
import { BudgetStatus } from "./BudgetPresentation";
import BudgetDrawer from "./BudgetDrawer";
import { budgetError, type Budget } from "./budgetApi";

import { namespaceBudgets } from "./namespaceBudgets";
import { budgetMatches } from "./budgetMatches";

const emptyLabels = {};
type Props = { labels?: Record<string, string>; token: string; namespace: string; name: string; uid?: string };
export default function PodBudgets(props: Props) {
  const context = useActiveContext();
  return <Lookup key={JSON.stringify([context, props.token, props.namespace, props.name, props.uid])} {...props} context={context} />;
}
function Lookup({ context, token, namespace, labels }: Props & { context: string }) {
  const [items, setItems] = useState<Budget[]>();
  const [selected, select] = useState<Budget>();
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  const available = Boolean(context && token && namespace && labels);
  useEffect(() => {
    if (!available) return;
    const controller = new AbortController();
    namespaceBudgets({ token, context, namespace, signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setItems(result);
    }).catch(e => { if (!controller.signal.aborted) setError(budgetError(e)); });
    return () => controller.abort();
  }, [available, token, context, namespace, attempt]);
  const matches = available ? items?.filter(item => budgetMatches(item.selector, labels ?? emptyLabels)) : undefined;
  return <><Section title="Disruption budgets" dividerPlacement="content">
    {!available && <Typography variant="body2" color="text.secondary">Pod labels or context unavailable.</Typography>}
    {available && !items && !error && <CircularProgress size={24} aria-label="Loading disruption budgets" />}
    {available && error && <Box role="alert"><ErrorState message={error} /><AppButton onClick={() => { setError(""); retry(n => n + 1); }}>Retry</AppButton></Box>}
    {matches?.length === 0 && <EmptyState message="No disruption budgets select this Pod." />}
    {!!matches?.length && <Box sx={{ overflowX: "auto" }}><Table size="small" aria-label="Matching disruption budgets">
      <TableHead><TableRow><TableCell>Budget</TableCell><TableCell>Disruptions allowed</TableCell><TableCell>Reported status</TableCell></TableRow></TableHead>
      <TableBody>{matches.map(item => <TableRow key={item.uid || item.name}>
        <TableCell><ResourceLinkChip label={item.name} onClick={() => select(item)} /></TableCell>
        <TableCell>{item.disruptionsAllowed}</TableCell><TableCell><BudgetStatus item={item} /></TableCell>
      </TableRow>)}</TableBody>
    </Table></Box>}
  </Section>
    {selected && <BudgetDrawer open token={token} namespace={namespace} name={selected.name} uid={selected.uid} onClose={() => select(undefined)} />}
  </>;
}
