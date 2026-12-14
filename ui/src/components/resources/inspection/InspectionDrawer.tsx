import { AppButton } from "../../shared/AppActions";
import React, { useEffect, useState } from "react";
import { Box, CircularProgress, Tab, Tabs } from "@mui/material";
import { useActiveContext } from "../../../activeContext";
import { drawerTabContentCompactSx } from "../../../theme/sxTokens";
import RightDrawer from "../../layout/RightDrawer";
import ResourceDrawerShell from "../../shared/ResourceDrawerShell";
import KeyValueTable from "../../shared/KeyValueTable";
import Section from "../../shared/Section";
import ErrorState from "../../shared/ErrorState";
import { inspectionError, kinds, readInspection, route, serviceDestination, type InspectionResource, type InspectionItem, type Webhook } from "./inspectionApi";

const yesNo = (value?: boolean) => value == null ? "Unknown" : value ? "Yes" : "No";
function WebhookSection({ hook }: { hook: Webhook }) {
  const dest = hook.destination;
  const target = dest?.type === "service" ? serviceDestination(dest.serviceRef) : dest?.type === "url" ? dest.url : "Unknown";
  return <Section title={hook.name}><KeyValueTable columns={2} rows={[
    { label: "Failure policy", value: hook.failurePolicy }, { label: "Destination", value: target },
  ]} />
    {hook.rules?.length ? hook.rules.map((rule, i) => <Section variant="plain" title={`Rule ${i + 1}`} key={i} sx={{ mt: 1.5 }}>
      <KeyValueTable columns={2} rows={[
        { label: "Operations", value: rule.operations?.join(", ") }, { label: "API groups", value: rule.apiGroups?.map(group => group || "core").join(", ") },
        { label: "Versions", value: rule.apiVersions?.join(", ") }, { label: "Resources", value: rule.resources?.join(", ") }, { label: "Scope", value: rule.scope },
      ]} /></Section>) : <Box sx={{ mt: 1 }}>No rules reported.</Box>}
  </Section>;
}
function Overview({ resource, item }: { resource: InspectionResource; item: InspectionItem }) {
  if (resource === "ingressclasses") {
    const ref = item.parametersRef;
    return <Section title="Controller"><KeyValueTable columns={2} rows={[
      { label: "Controller", value: item.controller }, { label: "Default", value: yesNo(item.isDefault) },
      { label: "Parameters", value: ref ? [ref.apiGroup, ref.kind, ref.namespace, ref.name].filter(Boolean).join("/") : undefined },
      ...(ref ? [{ label: "Parameters scope", value: ref.scope }] : []),
    ]} /></Section>;
  }
  if (resource === "priorityclasses") return <Section title="Scheduling"><KeyValueTable columns={2} rows={[
    { label: "Value", value: item.value }, { label: "Global default", value: yesNo(item.globalDefault) },
    { label: "Preemption policy", value: item.preemptionPolicy }, { label: "Description", value: item.description },
  ]} /></Section>;
  if (resource === "apiservices") return <><Section title="API registration"><KeyValueTable columns={2} rows={[
    { label: "Group", value: item.group === "" ? "core" : item.group }, { label: "Version", value: item.version },
    { label: "Available", value: item.available || "Unknown" }, { label: "Routing", value: route(item) },
  ]} /></Section>{item.conditions?.map(condition => <Section key={condition.type} title={condition.type + " condition"}>
    <KeyValueTable columns={1} rows={[{ label: "Status", value: condition.status }, { label: "Reason", value: condition.reason }, { label: "Message", value: condition.message }]} />
  </Section>)}</>;
  if (!Array.isArray(item.webhooks)) return <ErrorState message="Webhook details unavailable." />;
  return item.webhooks.length ? <>{item.webhooks.map(hook => <WebhookSection key={hook.name} hook={hook} />)}</> : <Section title="Webhooks">No webhooks configured.</Section>;
}

type Props = { open: boolean; token: string; name: string; uid?: string; resource: InspectionResource; onClose: () => void };
export default function InspectionDrawer(props: Props) {
  const context = useActiveContext();
  if (!props.open) return null;
  return <Session key={JSON.stringify([context, props.token, props.resource, props.name, props.uid])} {...props} context={context} />;
}
function Session({ context, token, name, uid, resource, onClose }: Props & { context: string }) {
  const [item, setItem] = useState<InspectionItem | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!context) return;
    const controller = new AbortController();
    readInspection(resource, name, uid, token, context, controller.signal)
      .then(result => { if (!controller.signal.aborted) setItem(result); })
      .catch(e => { if (!controller.signal.aborted) setError(inspectionError(e)); });
    return () => controller.abort();
  }, [context, token, resource, name, uid, retry]);
  const isClass = resource === "ingressclasses" || resource === "priorityclasses";
  return <RightDrawer open onClose={onClose}><ResourceDrawerShell title={`${kinds[resource]}: ${name}`} onClose={onClose} token={token}
    resourceIcon={resource === "ingressclasses" ? "networking" : resource === "priorityclasses" ? "policy" : "extensions"}
    resourceIdentity={isClass ? undefined : { resource, name, uid: item?.uid }}>
    <><Tabs value={0}><Tab label="Overview" data-keyboard-action-id="drawer.tab.overview" /></Tabs>
    <Box className="kview-native-scrollbar" sx={{ ...drawerTabContentCompactSx, overflowWrap: "anywhere" }}>
      {!context || error ? <><ErrorState message={error || "Select a context first."} notFoundMessage="The resource or its API was not found." />{context && <AppButton onClick={() => { setError(""); setRetry(n => n + 1); }}>Retry</AppButton>}</>
        : !item ? <CircularProgress size={24} /> : <Overview resource={resource} item={item} />}
    </Box></>
  </ResourceDrawerShell></RightDrawer>;
}
