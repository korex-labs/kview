# Views And Resources

kview covers common Kubernetes resources and related operator workflows.

## What This Is For

Resource views provide list-first navigation into Kubernetes objects, related
resources, signals, events, metadata, and YAML.

## Actions on selected rows

In lists with **Select**, mark individual objects, then open **Actions** and choose an operation. The menu opens even if Delete is the only option; choosing it opens confirmation, not a deletion request. A batch contains at most 50 explicit objects in one context. A list filter only changes what you see; it never becomes the target of an action. For example, deleting selected Jobs also applies to active Jobs if you selected them. Suspending a CronJob stops future schedules, not Jobs already running.

Review the context and the names under **Selected objects** before confirming. For deletion, type the displayed phrase once for the batch. Results are reported per object: a permission denial or a replaced object does not undo successful requests elsewhere in the batch. An accepted deletion can still be waiting on finalizers. If the connection drops, inspect the objects before retrying.

### Bulk action coverage

Each line lists all bulk actions for those resources. Drawer actions are separate.

- **Deployments, StatefulSets:** Rollout restart, Scale, Delete.
- **DaemonSets:** Rollout restart, Delete. **ReplicaSets:** Scale, Delete.
- **CronJobs:** Suspend schedules, Resume schedules, Delete. **Jobs:** Delete only.
  Running a CronJob now or rerunning a Job creates a new Job; neither is a bulk action.
- **Pods, Nodes, Namespaces:** Delete only. Deleting a namespace also deletes its contents.
- **Persistent Volumes and Persistent Volume Claims:** Delete only. Check bindings
  and reclaim policy first; workloads may lose access to data.
- **Services, Ingresses, Network Policies, ConfigMaps, Secrets, ResourceQuotas,
  LimitRanges:** Delete only.
- **Service Accounts, Roles, Role Bindings, Cluster Roles, Cluster Role Bindings:** Delete only.
- **Custom Resource Definitions:** Delete only. Deleting a definition also deletes
  its custom resources, even when those instances are not listed on screen.
- **No bulk actions:** Horizontal Pod Autoscalers, Pod Disruption Budgets, Storage
  Classes, Volume Attachments, API Services, validating and mutating webhook
  configurations, and custom resource instances (namespaced or cluster-scoped).
  Helm releases, the chart catalog, and Dashboard summaries do not accept batches either.

Deletion uses the normal grace period by default. **Force delete immediately** requests a zero grace period for every selected object; reserve it for stuck deletions. The bulk dialog does not change propagation policy. YAML edits, patches, and user-defined actions are not bulk actions. Rows
without an observed object UID cannot be selected. Read-only mode blocks mutations;
otherwise Kubernetes checks permissions for each selected object.

## Dashboard

Dashboard summarizes cluster and namespace health. It shows totals, workload
state, namespace snapshots, node summaries, and attention signals.

Signals are designed for triage. They include severity, likely cause, suggested
action, and quick-filter keys when available.

Dashboard signal filtering has optional behavior controlled by Settings:

- By default, selecting a signal chip replaces the active filter.
- With **Combined dashboard signal filters** enabled, non-derived signal chips
  can be selected together. kview requests the selected filters as one combined
  signal query and narrows the remaining chip choices to matching signals.
- With **Dashboard favourite namespace filters** enabled, the dashboard includes
  signal chips for favourited namespaces in the active context.
- With **Dashboard recent namespace filters** enabled, the dashboard includes
  signal chips for recently visited namespaces in the active context.

Dashboard refresh cadence is configured in Dataplane settings, not in the
Appearance section. Wide and diagnostic dataplane profiles apply a minimum
refresh floor so broad dashboard refreshes do not run too aggressively.

## Workloads

Workload views include Pods, Deployments, StatefulSets, DaemonSets, ReplicaSets,
Jobs, CronJobs, and Horizontal Pod Autoscalers.

Use these views to inspect readiness, age, images, restarts, conditions,
related resources, logs where supported, and YAML.

## Networking

Networking views include Services and Ingresses. They focus on selectors,
endpoints, backend readiness, hosts, TLS, and related pods or workloads.

## Policy

Policy views include Network Policies, ResourceQuotas, LimitRanges, and Pod
Disruption Budgets. Use the budget view to inspect voluntary eviction allowances.
The other policy views show namespace traffic policy, resource quota usage, default/min/max limits,
and the selectors or rules that influence workload admission and connectivity.

## Configuration

Configuration views include ConfigMaps and Secrets. kview surfaces metadata,
usage signals where available, and YAML. Secret values are handled cautiously
and are not treated as normal display text.

## Access Control

Access control views include Service Accounts, Roles, Role Bindings, Cluster
Roles, and Cluster Role Bindings. These views help trace subjects, rules, and
bindings across namespaced and cluster-scoped RBAC.

## Storage

Use Persistent Volume Claims and Persistent Volumes to inspect binding and
capacity. Open Storage Classes for provisioning policy and Volume Attachments
for attachment state and target Nodes. See **Storage** for the Pod-to-volume
investigation workflow.

## Helm

Helm views include releases and a chart catalog read from Helm release storage,
with an explicitly marked cached fallback when that catalog read fails. Release
actions are capability-aware. Guarded recovery is a separate confirmed workflow
for deleting one eligible history Secret, not a rollback or uninstall.

## Extensions

Extension views include Custom Resource Definitions, namespaced custom
resources, and cluster-scoped custom resources. These views help discover and
inspect CRDs without requiring kview-specific code for each custom kind.

Under **Extensions**, open **API Services** to see which API groups and versions
are registered locally and which route to a Service. Select a row for the
reported availability condition, reason, and message. **Unknown** is not the
same as `False`.

**Validating Webhook Configurations** and **Mutating Webhook Configurations**
show a webhook count per configuration. Select a configuration to inspect each
webhook’s admission rules, failure policy, and destination. URL destinations
show the origin only. These views read configuration, not traffic: kview does
not contact the destination, test admission, or infer an outage. Lists require
cluster-scoped list permission; opening a row separately requires get.

## Permission And Data Notes

Resource visibility follows the active Kubernetes context and RBAC permissions.
When kview cannot read a resource directly, it may still show derived or cached
data if the dataplane already has enough visible snapshots to build a useful
view. List metadata describes freshness, coverage, degradation, and completeness
when that information is available.

Select **Explain** beside list metadata to see what those values mean together
with the active dataplane profile, observer state, scheduler pressure, and
namespace sweep state already known to kview. The list metadata remains the
authoritative description of that list: for example, a stale snapshot can still
be complete, while partial or unknown coverage does not prove that a resource is
missing. Opening **Explain** does not refresh the list or read Kubernetes. If
runtime explanation is unavailable, the list metadata remains visible.

In **Namespace sweep**, **Cached summaries** is the primary coverage measure.
It means kview can build the namespace row summary from at least one cached
Pods, Deployments, ResourceQuotas, or LimitRanges snapshot. The Hot, Warm, Cold,
Stale, and Unknown values show the worst freshness among those available summary
sources, not every resource kind in the namespace. **Swept this runtime**,
**Due for re-sweep**, and **No runtime sweep record** describe only the current
kview process history. A namespace with no
runtime sweep record can still have a cached summary from earlier activity or a
previous process.

## Related Settings

- **Dataplane**
- **Resource Tags**
- **Smart Filters**
- **Dashboard signal filter options**
