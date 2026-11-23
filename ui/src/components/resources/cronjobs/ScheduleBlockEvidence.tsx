import React, { useState } from "react";
import type { ApiResourceIdentity } from "../../../types/api";
import { fmtTimeAgo } from "../../../utils/format";
import KeyValueTable from "../../shared/KeyValueTable";
import ResourceIdentityDrawer from "../../shared/ResourceIdentityDrawer";
import ResourceLinkChip from "../../shared/ResourceLinkChip";
import Section from "../../shared/Section";
import { resolveResourceDrawerIdentity } from "../../shared/resourceMapIdentity";
import type { ScheduleBlock } from "./cronJobStatus";

export default function ScheduleBlockEvidence({ block, namespace, token, lastScheduleTime, lastSuccessfulTime }: {
  block: ScheduleBlock; namespace: string; token: string; lastScheduleTime?: number; lastSuccessfulTime?: number;
}) {
  const [target, setTarget] = useState<ApiResourceIdentity | null>(null);
  const link = (resource: "jobs" | "pods", name: string, uid?: string) => {
    const identity = uid && resolveResourceDrawerIdentity({ resource, name, namespace, uid });
    return identity ? <ResourceLinkChip label={name} title={`Open ${identity.kind} resource map`} onClick={() => setTarget(identity)} /> : name;
  };
  return <Section title="Job active past scheduled time">
    <p>Cached timing suggests a possible overlap, not a confirmed controller decision to skip a run.</p>
    <KeyValueTable columns={2} rows={[
      { label: "Active Job", value: link("jobs", block.jobName, block.jobUID) },
      { label: "Active Job started", value: fmtTimeAgo(block.jobStartedAt) },
      { label: block.missedScheduleBy ? "Scheduled time (estimated upper bound)" : "Scheduled time", value: fmtTimeAgo(block.missedScheduleAt) },
      { label: "Last schedule", value: fmtTimeAgo(lastScheduleTime) },
      { label: "Last success", value: fmtTimeAgo(lastSuccessfulTime) },
      ...(block.podName ? [{ label: "Pod", value: link("pods", block.podName, block.podUID) }] : []),
      ...(block.podReason ? [{ label: "Pod reason", value: block.podReason }] : []),
    ]} />
    {target && <ResourceIdentityDrawer token={token} identity={target} destination="resource-map" onClose={() => setTarget(null)} />}
  </Section>;
}
