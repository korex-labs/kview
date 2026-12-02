import React, { useEffect, useRef, useState } from "react";
import { Alert, Box } from "@mui/material";
import MutationDialog from "./MutationDialog";
import { buildDeleteDescriptor } from "../../lib/actions/builders";
import type { ExecuteActionResult, MutationActionDescriptor } from "../../lib/actions/types";
import { getResourceLabel, type ListResourceKey } from "../../utils/k8sResources";
import { apiPostWithContext, toApiError } from "../../api";
import { getConnectionState } from "../../connectionState";


export type BulkTarget = { namespace?: string; name: string; uid: string };
type Spec = { label: string; action: string; group: string; operation: string };
const catalog: Record<string, Spec[]> = {};
function register(group: string, resource: string, prefix: string, operations: string[]) {
  catalog[resource] = operations.map(operation => ({ group, operation,
    label: ({ delete: "Delete", restart: "Rollout restart", scale: "Scale", suspend: "Suspend schedules", resume: "Resume schedules" })[operation] ?? operation,
    action: prefix + (operation === "resume" ? "suspend" : operation),
  }));
}
register("batch", "jobs", "job.", ["delete"]);
register("batch", "cronjobs", "cronjob.", ["suspend", "resume", "delete"]);
register("apps", "deployments", "", ["restart", "scale", "delete"]);
register("apps", "statefulsets", "statefulset.", ["restart", "scale", "delete"]);
register("apps", "daemonsets", "daemonset.", ["restart", "delete"]);
register("apps", "replicasets", "replicaset.", ["scale", "delete"]);
for (const [group, resource, prefix] of [
  ["", "pods", "pod"], ["", "nodes", "nodes"], ["", "services", "service"], ["", "configmaps", "configmap"], ["", "secrets", "secret"], ["", "serviceaccounts", "serviceaccount"], ["", "namespaces", "namespaces"], ["", "resourcequotas", "resourcequota"], ["", "limitranges", "limitrange"], ["", "persistentvolumes", "persistentvolumes"], ["", "persistentvolumeclaims", "persistentvolumeclaims"],
  ["networking.k8s.io", "ingresses", "ingress"], ["networking.k8s.io", "networkpolicies", "networkpolicy"], ["rbac.authorization.k8s.io", "roles", "role"], ["rbac.authorization.k8s.io", "rolebindings", "rolebinding"], ["rbac.authorization.k8s.io", "clusterroles", "clusterrole"], ["rbac.authorization.k8s.io", "clusterrolebindings", "clusterrolebinding"], ["apiextensions.k8s.io", "customresourcedefinitions", "customresourcedefinitions"],
]) register(group, resource, prefix + ".", ["delete"]);
export const bulkActionsFor = (resource: string): Spec[] => catalog[resource] ?? [];
type Props = { operation: string; resource: string; context: string; token: string; targets: BulkTarget[]; onClose: () => void; onComplete: () => void; onStart?: () => void };
type Result = BulkTarget & { status: string; message: string };
const targetName = (t: BulkTarget) => t.namespace ? `${t.namespace}/${t.name}` : t.name;
export default function BulkActionsDialog(props: Props) {
  return <Confirmation key={JSON.stringify([props.token, props.context, props.resource, props.targets])} {...props} />;
}
function Confirmation({ operation, resource, context, token, targets, onClose, onComplete, onStart }: Props) {
  const actions = bulkActionsFor(resource);
  const spec = actions.find(a => a.operation === operation);
  const [results, setResults] = useState<Result[]>([]);
  const sent = useRef(false);
  const active = useRef(true);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  if (!spec) return null;
  const kind = getResourceLabel(resource as ListResourceKey);
  const description = operation === "delete" ? "Requests deletion of every listed object. Dependent resources may also be removed."
    : operation === "suspend" ? "Already running Jobs will continue." : operation === "resume" ? "Missed schedules may run when resumed." : undefined;
  const title = `${spec.label} · ${targets.length} ${kind}`;
  const descriptor: MutationActionDescriptor = operation === "delete"
    ? buildDeleteDescriptor({ id: spec.action, title, group: spec.group, resource, description, requiredValue: `DELETE ${targets.length} ${resource.toUpperCase()}` })
    : { id: spec.action, title, description, risk: "low", confirmSpec: { mode: "simple" },
        paramSpecs: operation === "scale" ? [{ kind: "numeric", key: "replicas", label: "Replicas per workload", min: 0, required: true }] : undefined };
  const accepted = results.filter(r => r.status === "ok").length;
  async function execute(params?: Record<string, unknown>): Promise<ExecuteActionResult> {
    if (!spec || sent.current || !context || !token || !targets.length || targets.length > 50 || getConnectionState().health === "unhealthy") return {success:false, message:"Cannot execute this selection."};
    if (operation === "scale" && Number(params?.replicas) > 2147483647) return {success:false, message:"Replica count is too large."};
    sent.current = true; onStart?.();
    try {
      const reply = await apiPostWithContext<{results: Result[]}>("/api/actions/bulk", token, context, { group: spec.group, apiVersion: spec.group ? spec.group + "/v1" : "v1", resource, action: spec.action, params: operation === "resume" || operation === "suspend" ? {suspend: operation === "suspend"} : params ?? {}, targets });
      if (reply.results?.length !== targets.length || targets.some((t,i) => t.uid !== reply.results[i]?.uid || targetName(t) !== targetName(reply.results[i]))) throw new Error("Incomplete action results");
      if (active.current) setResults(reply.results);
      return {success:true};
    } catch (e) {
      return {success:false, message:`${toApiError(e).message}. Check the objects before retrying; some requests may already have taken effect.`};
    } finally { if (active.current) onComplete(); }
  }
  return <MutationDialog key={operation} open token={token} descriptor={descriptor} targetRef={{ context, kind, name: "" }} execute={execute} onClose={onClose}
    batch={{ names: targets.map(targetName),
      results: results.length > 0 && <><Alert severity={accepted === results.length ? "success" : accepted ? "warning" : "error"}>{accepted} of {results.length} requests accepted</Alert>
        <Box component="ul" sx={{ pl: 3 }}>{results.map(r => <li key={r.uid}><strong>{targetName(r)}</strong> — {r.status}: {r.message}</li>)}</Box></>,
    }} />;
}