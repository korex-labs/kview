import { AppButton } from "../../shared/AppActions";
import React, { useEffect, useState } from "react";
import { Box, CircularProgress, Tab, Tabs } from "@mui/material";
import { useActiveContext } from "../../../activeContext";
import RightDrawer from "../../layout/RightDrawer";
import ResourceDrawerShell from "../../shared/ResourceDrawerShell";
import { drawerBodySx, drawerTabContentSx } from "../../../theme/sxTokens";
import DetailTabIcon from "../../shared/DetailTabIcon";
import ResourceLinkChip from "../../shared/ResourceLinkChip";
import ResourceIdentityDrawer from "../../shared/ResourceIdentityDrawer";
import Section from "../../shared/Section";
import { BudgetSelector, BudgetStatus } from "./BudgetPresentation";
import KeyValueTable from "../../shared/KeyValueTable";
import ErrorState from "../../shared/ErrorState";
import { budgetError, budgetResource, getBudget, type Budget } from "./budgetApi";

type Props = { open: boolean; namespace: string; name: string; uid?: string; token: string; onClose: () => void };
export default function BudgetDrawer(props: Props) {
  const context = useActiveContext();
  return props.open ? <Detail key={JSON.stringify([context, props.token, props.namespace, props.name, props.uid])} {...props} context={context} /> : null;
}
function Detail({ context, token, namespace, name, uid, onClose }: Props & { context: string }) {
  const [namespaceOpen, setNamespaceOpen] = useState(false);
  const [item, setItem] = useState<Budget>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    getBudget({ context, token, namespace, signal: controller.signal }, name, uid).then(value => {
      if (!controller.signal.aborted) setItem(value);
    }).catch(e => { if (!controller.signal.aborted) setError(budgetError(e)); });
    return () => controller.abort();
  }, [context, token, namespace, name, uid, attempt]);
  return <RightDrawer open onClose={onClose}><ResourceDrawerShell resourceIcon="policy" token={token} title={`PodDisruptionBudget: ${name}`} resourceIdentity={{ resource: budgetResource, namespace, name, uid: item?.uid }} onClose={onClose}>
    <>
      <Tabs value={0}><Tab icon={<DetailTabIcon label="Overview" />} iconPosition="start" label="Overview" data-keyboard-action-id="drawer.tab.overview" /></Tabs>
      <Box sx={drawerBodySx}>{error ? <><ErrorState message={error} /><AppButton onClick={() => { setError(""); setAttempt(n => n + 1); }}>Retry</AppButton></> : !item ? <CircularProgress size={24} /> :
        <Box className="kview-native-scrollbar" sx={drawerTabContentSx}>
        <Section title="Budget specification"><KeyValueTable columns={2} rows={[
          { label: "Namespace", value: <ResourceLinkChip label={namespace} onClick={() => setNamespaceOpen(true)} /> }, { label: "Selector", value: <BudgetSelector selector={item.selector} /> },
          { label: "Min available", value: item.minAvailable }, { label: "Max unavailable", value: item.maxUnavailable },
        ]} /></Section>
        <Section title="Controller status"><KeyValueTable columns={2} rows={[
          { label: "Current healthy", value: item.currentHealthy }, { label: "Desired healthy", value: item.desiredHealthy },
          { label: "Expected Pods", value: item.expectedPods }, { label: "Disruptions allowed", value: item.disruptionsAllowed },
          { label: "Generation", value: item.generation }, { label: "Observed generation", value: item.observedGeneration },
          { label: "Reported status", value: <BudgetStatus item={item} /> },
        ]} /></Section></Box>}</Box>
    </>
  </ResourceDrawerShell>
    {namespaceOpen && <ResourceIdentityDrawer token={token} identity={{ resource: "namespaces", name: namespace }} onClose={() => setNamespaceOpen(false)} />}
  </RightDrawer>;
}
