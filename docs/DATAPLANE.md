# Dataplane (read side)

The **dataplane** (`internal/dataplane`) is the read-side subsystem for cluster observation: per-context **planes**, **snapshots**, a **scheduler**, **observers**, and **projections**. Ordinary Kubernetes mutations use the shared action framework (`POST /api/actions`); specialized Pod Debug and guarded Helm recovery endpoints remain outside dataplane read ownership. See the explicit exceptions in `API_READ_OWNERSHIP.md`. Dataplane-owned signal acknowledgements and runtime suppressions mutate only kview's local operator state.

For **which HTTP routes** use snapshots vs projections vs direct reads, see [API_READ_OWNERSHIP.md](API_READ_OWNERSHIP.md).

---

## Manager and planes

- **`DataPlaneManager`** creates one **`ClusterPlane`** per kube **context** name (lazy: planes appear on first use for that context).
- Each plane holds:
  - **Capability registry** (learned from namespaces, nodes, pods, deployments reads among others)
  - **Snapshot stores** for supported resource kinds (cluster-wide and namespaced)
  - **Observer state** for namespaces and nodes
  - Coarse **plane health**

Clients are resolved via `cluster.Manager.GetClientsForContext`.

---

## Snapshots

Snapshots are the unit of cached list data. **`kube.List*`** runs **inside** dataplane snapshot execution (scheduler, TTL cache, normalized errors)—not in HTTP handlers for migrated list routes.

**Cluster-scoped snapshot kinds:** namespaces, nodes, persistentvolumes, clusterroles, clusterrolebindings, customresourcedefinitions, **nodemetrics**.

**Namespaced snapshot kinds:** pods, deployments, daemonsets, statefulsets, replicasets, jobs, cronjobs, horizontalpodautoscalers, services, ingresses, networkpolicies, persistentvolumeclaims, configmaps, secrets, serviceaccounts, roles, rolebindings, helmreleases, resourcequotas, limitranges, **podmetrics**.

Typical TTLs are on the order of **~15s** for namespaced workload lists and namespaces, **~30s** for nodes (see code for exact values). The metrics kinds (`podmetrics`, `nodemetrics`) default to a **~30s** TTL controlled by `policy.Metrics.PodMetricsTTLSeconds` / `NodeMetricsTTLSeconds`. Metrics snapshots set the per-descriptor `skipPersistence` flag and are therefore **never written to the bbolt cache**: the data is high-churn, short-lived, and meaningless across process restarts.

Snapshot persistence is optional and enabled by default unless the user has explicitly disabled it in Settings. kview stores dataplane list snapshots in a local bbolt file under the user cache directory, together with a compact name index for cached quick-access search. Persisted snapshots are restored on demand for the exact context/kind/namespace before the normal startup-cache decision; creating a plane no longer decodes every saved snapshot or eagerly loads all signal history. They remain available as stale fallback data when a live refresh cannot replace them. Hydrated snapshots keep stale/degraded metadata rather than appearing fresh, and they do not overwrite already-loaded in-memory snapshots. Secret list snapshots contain list metadata such as name/type/key count, not secret values; detail drawers still perform targeted live reads.

A single background worker enumerates persisted keys one cell at a time and
yields between turns to foreground restoration. Background payload decoding is
limited to 4 MiB per cell; larger cells remain demand-loadable. Failed cells get
bounded retries and leave coverage partial, rather than converting missing data
into authoritative emptiness. Successful foreground repair may leave the
conservative partial marker until a later hydration pass. Concurrent requests
coalesce by exact cell and persistence epoch. Publication checks the cell
revision and policy epoch, so a late disk read cannot overwrite a LIST/Live
publication or resurrect a cleared cell.

While an exact context is restoring snapshots, namespace-list enrichment (including
Dashboard-triggered sweeps) and asynchronous node-metrics warming skip admission.
The all-context timer holds its cursor while the active context restores, and a
warm pass does not activate observers or read Kubernetes for a restoring target.
The next eligible request or scheduled cycle retries under normal policy, even
if restoration ended with missing cells. No waiter is created per request.
Foreground snapshot reads and the active namespace/node observers do not wait
for the pass; already admitted work is not cancelled.

Retention cleanup is deferred and record-wise, including unopened contexts and
persisted search rows. Subsequent maintenance passes are scheduled after a
one-minute interval; expiry is checked on restoration independently of physical
cleanup. Maintenance does not imply immediate disappearance from the persisted
search index at the expiry boundary. Shutdown prevents further publication and
wakes the worker; an already-running synchronous persistence operation finishes
before that worker exits. Cache-only map and revision reads remain cache-only,
not implicit restoration or Kubernetes reads.

`GET /api/dataplane/search?q=…` provides cached quick-access search over indexed dataplane snapshots for the active context. Search is **not** realtime cluster-wide discovery: it only returns dataplane resources already observed and indexed from in-memory or persisted snapshots. Matching includes resource name, namespace, kind, cluster, and cached list health/signal fields when available. Search accepts AND-combined `kind:`, `ns:`/`namespace:`, `name:`, `cluster:`/`context:`, `health:`, `status:`, `signal:` and `attention:true|false` filters, including double-quoted values. Name is substring matching; other fields are exact, case-insensitive matches with explicit kind aliases. Invalid or unsupported filters remain literal text. Context filters only narrow the active scope. RAM identities shadow persisted rows before filtering, and matching precedes pagination. Parsing is bounded to 4,096 UTF-8 bytes and 64 terms; larger queries remain literal. Results are ordered for quick access: Helm releases first, then deployments, then ReplicaSets/DaemonSets/StatefulSets, then the remaining kinds. The endpoint supports capped paging with `limit`/`offset` and `hasMore`, and returns additive health/signal fields (`healthBucket`, `signalSeverity`, `signalCount`, `needsAttention`, `matchReason`) for result presentation. Clicking a result opens the normal resource detail drawer, which performs the targeted live detail read for that resource.

---

## Namespace-first cached search

Search accepts optional exact `namespace` and `excludeNamespace` parameters.
The latter includes cluster-scoped resources. Each partition has independent
`offset`/`hasMore`; explicit `ns:`/`namespace:` query filters override these
preference parameters. Active-context isolation is unchanged.

The header searches both partitions after one debounce in namespaced views,
publishing local results without waiting for the rest and holding early broad
results until the local request completes. Query, token, context and namespace
changes invalidate previous responses. Inline filter chips replace their draft
text after a delimiter or blur; Map entries live inside the results dropdown.

RAM collection peeks the selected namespace directly and skips unrelated kind
stores for explicit kind filters. Persistence still traverses the existing
name-ordered index, but rejects unrelated identity keys before JSON decoding
and retains bounded top-K candidates rather than sorting every matching row.
This is not a new namespace index or a frozen multi-request snapshot; deep
offsets and RAM-shadowing overfetch still increase candidate retention. No
migration, implicit hydration or Kubernetes request is involved.

## Live list subscriptions

Live is explicitly allowlisted for `pods`, `deployments`, `statefulsets`,
`daemonsets`, `replicasets`, `jobs`, and `cronjobs` only. A visible list opts in
for one exact context/namespace/kind identity; favourites and background
namespace enrichment do not subscribe other namespaces or kinds. There is no
all-namespace or cluster-scoped Live mode. The shared backend lives in
`live_pods.go` with typed adapters in `live_resource_adapters.go`; the historical
Pod names do not limit the shared worker to Pods.

- A worker performs an initial Kubernetes LIST and a real WATCH from its resource
  version, publishing normalized in-memory snapshots. Expired versions require
  relisting; transient failures reconnect with backoff. Coalesced SSE messages
  carry committed revision/state metadata, not row deltas or event replay.
- Ownership is per context, namespace, and kind. A publication epoch gate keeps
  older ordinary LIST results from overwriting watch-owned state. Mutation
  invalidation/manual resync requests are bounded rather than opening another
  observer or issuing unbounded per-event LISTs.
- Shared manager limits are eight active cells and 32 subscribers across the
  allowlist, with eight subscribers per cell. Each worker bounds its object set
  to 10,000 objects / 32 MiB, coalesces publication at 250 ms, and bounds explicit
  resync requests to a five-second interval. Subscriber notification queues hold
  one latest update rather than accumulating every transition.
- HTTP leases last at most five minutes, with 15-second heartbeats and five-second
  write deadlines. Cancellation releases a subscriber; releasing the last one
  cancels the upstream worker and marks the retained snapshot stale. Shutdown
  closes workers for every allowlisted kind. Capacity, denial, and upstream
  failures are explicit errors/states, never a healthy empty list.
- Row delivery uses `refresh=revision` on the corresponding list route: exact
  explicit context and namespace, existing in-memory cache only, `503` when
  absent. No observer admission, plane hydration, source LIST, metrics warmup,
  Events lookup, or detail fan-out is triggered by this read.

Live is off by default. With it off, the list retains ordinary polling and
manual **Refresh** (policy-controlled TTL bypass, not an RBAC/scheduler bypass).
With it on, ordinary polling is suspended and Refresh is hidden even during
reconnection or blocked/stopped states. Hiding the tab pauses the subscription;
returning reconnects if enabled. Context/namespace/kind changes, disable, and
unmount cancel obsolete work; transient snapshot delivery failures retry with
backoff without requiring another watch event. Turning Live off is the explicit
polling/manual-refresh fallback.

The success-colored chip requires a non-stale committed stream revision applied
to the exact token/context/namespace/kind table identity. A socket connection or
notification alone is insufficient. Deletion or UID replacement invalidates
selection and the drawer instead of reusing a same-name resource instance.

Metrics, detail evidence, relations, and Events keep their independent loading
and freshness contracts. CronJobs publish only the resource and its status;
Kubernetes Events and event-derived schedule warnings are not streamed. Watch
publication does not synchronously persist each event. Live does not promise
zero latency or every intermediate Kubernetes state. See
[API read ownership](API_READ_OWNERSHIP.md#live-pod-and-workload-streams) and
[operator Help](user/pods-workloads.md#live-pods-and-workloads).

---

## Scheduler

Each running task owns one distinct slot until it exits. Preemption requests
cancellation; it does not free the slot early. A caller can stop waiting even
while the previous task is shutting down. If cancellation races with a grant,
the scheduler must return any unused slot to the queue exactly once.

A shared **work scheduler** limits concurrent snapshot work per cluster, **deduplicates** in-flight work by key, applies **priorities** (user-facing API vs dashboard vs observers vs enrichment), and retries transient failures with backoff. It also maintains per-cluster adaptive health from recent pressure signals (rate limits, timeouts, transient upstream/proxy/connectivity failures) so background work can slow down before it starves foreground/user-facing reads. Background/observer/enrichment reads use source-aware adaptive TTLs: when a cluster is limited/throttled or has queued work, cached snapshots remain acceptable for longer, with an extra multiplier for expensive kinds such as custom resources, CRDs, RBAC, ConfigMaps, and Secrets. Critical/high foreground reads keep the configured base TTL/manual-refresh behavior. Periodic all-context warmup intentionally skips cluster-scoped custom-resource inventory outside `diagnostic` profile because that fan-out is expensive and can trigger client-side throttling every warmup interval.

Operators can inspect **running and queued** snapshot work plus scheduler health via `GET /api/dataplane/work/live` (authenticated like other `/api` routes). Work rows include cluster, kind, namespace (if any), priority, source label (e.g. api, observer, enrichment), and queue/run timing. Health rows include state (`healthy`, `limited`, `throttled`, `recovering`), background admission (`open`, `limited`, `paused`), recent failure/success counts, last pressure class, and a human-readable paused/limited reason. Pressure rows include per-cluster running/queued counts, low-priority queue counts, longest queue wait, and slot limit. Namespace sweep rows report cache-backed row-summary availability and freshness separately from current-process sweep timestamps, plus hourly budget use, stage/progress, system exclusions, and the current paused/eligible reason. The Activity panel surfaces the same evidence without treating a missing runtime sweep timestamp as missing cached data.

`GET /api/dataplane/explanation` is the narrower active-context operator
explanation contract. It combines the effective profile with only already-loaded
observer, scheduler-pressure, and namespace-sweep state for the explicit
`X-Kview-Context`. It peeks in-memory state and never creates or hydrates a plane,
starts observers, schedules work, probes capabilities, or reads Kubernetes. An
unloaded plane is returned truthfully as `loaded: false`; absent scheduler or
observer evidence is not synthesized as healthy.

Namespace sweep reporting separates cache-backed evidence from process-local
sweep history. A cached row summary is available when at least one of its
Pods, Deployments, ResourceQuotas, or LimitRanges source snapshots is cached.
Hot/Warm/Cold/Stale/Unknown is the worst freshness among those present source
snapshots; it does not claim that every resource kind warmed for that namespace
has the same freshness. Swept-this-runtime, due-for-
re-sweep, and no-runtime-sweep-record counts describe only timestamps held by the
current process and must not be interpreted as cache presence or absence.

---

## Projections

**Projections** assemble responses from **snapshots and composed metadata only**. They must not perform extra live kube reads “behind the back” of the documented API contract.

Notable projection:

- **`NamespaceSummaryProjection`** backs `GET /api/namespaces/{name}/summary`: counts, health-style rollups, RBAC counts (serviceaccounts/roles/rolebindings), Helm release count/list, `workloadByKind`, and **`NamespaceSummaryMetaDTO`** (`freshness`, `coverage`, `degradation`, `completeness`, `state`). If at least one contributing snapshot is usable, the endpoint returns a degraded/partial payload instead of hard-failing the whole summary.

### Helm ownership projection

The Helm release Resource Map lazily posts canonical manifest seeds to
`POST /api/dataplane/resource-ownership` with an explicit context and depth two.
This is one cache-only multi-root ownership projection, not an ordinary Resource
Map request per declaration. The product-level Helm root stays in the frontend.
Unknown/custom declarations retain manifest navigation without fabricated GVRs.

The response separates canonical roots, ownership nodes/edges, owner-scoped Pod
groups, cache evidence, coverage, and truncation. Canonical joins include UID;
sample Pod navigation uses the returned full identity. Only resolved ownership
edges connect descendants, and omitted manifest seeds are not appended as
disconnected subgraphs. The UI preserves declared served versions and sorts the
merged topology deterministically.

Pod-group cards are a presentation union, not Kubernetes identities. Expansion
shows at most ten returned members of one immediate-owner group and makes no
requests. A separate 200-card display budget includes all topology, groups and
expanded members, with explicit display truncation. Cached observed totals,
bounded samples, collapsed groups and displayed counts remain distinct.

History classification runs per owning Deployment/CronJob, independent of graph
depth. It keeps latest/unknown ReplicaSets and failed/unknown Jobs visible and
never hides separately declared roots or follows reference edges. `jobStatus:
Complete` is consumed as the backend's verified successful-terminal signal, not
inferred from inactive or failed counts. Ordinary Resource Map history defaults
and API depth are unchanged.

Request state is scoped to context, credentials, namespace, release and drawer
lifetime. Tab changes abort the ownership request; late or mismatched-context
responses cannot publish. The UI displays declarations if cached ownership fails.

### Derived projections

Some useful operator views can be **derived** from resources the user is allowed to read even when the direct target resource is denied or unavailable. These are intentionally labeled as derived, **sparse**, and **inexact** rather than presented as authoritative list snapshots.

Current derived dashboard projections:

- **Node workload rollups** are derived from cached pod snapshots. They infer node names, pod counts, namespaces, non-running pods, and restart-heavy pod signals from `pod.spec.nodeName` already present in pod list DTOs. They do **not** include node capacity, allocatable CPU/memory, taints, labels, or pods outside cached namespaces.
- **Helm chart catalog rows** are derived from cached Helm release snapshots. They group releases by chart name, with chart versions/statuses shown as version rollups in details, which remains useful when a direct cluster-scoped Helm chart catalog read is unavailable. They do **not** imply a live Helm repository/catalog scan.

The same derived data can also be served as a fallback through the canonical list/detail surfaces:

- `GET /api/nodes` and `GET /api/nodes/{name}` can return derived node rows/details when direct node reads fail but cached pods identify nodes. The UI keeps the normal Nodes table/drawer deep-link behavior and labels the data as derived.
- `GET /api/helmcharts` can return derived chart rows when the direct chart catalog read fails but cached Helm releases are available. The UI keeps the normal Helm Charts table/drawer behavior and labels the rows as derived.

Rule of thumb: derived projections can support correlation and triage, but the UI/API must expose `source`, `coverage`, `completeness`, and notes so operators understand what was inferred and what was not observed.

---

## Dashboard summary

The Dashboard UI uses two cache-backed projections. `GET /api/dashboard/signals`
returns visibility/coverage readiness metadata, the filtered signal panel, and
derived node/Helm triage rows; it skips dataplane statistics and cached usage.
`GET /api/dashboard/dataplane` returns plane/scope, visibility, coverage,
resource totals, cached usage, and runtime statistics; it skips signal
detection, signal history updates, and signal sorting. Both routes preserve
`EnsureObservers`, context pinning, bounded timeouts, and node-metrics warmup.
The legacy `GET /api/dashboard/cluster` and tagged query route remain available
with the combined response contract.

`GET /api/dashboard/cluster` uses **`DashboardSummary`**: namespace and node snapshot blocks, trust copy, resource totals for all dataplane-owned namespaced list kinds from cached namespace snapshots, heuristic **signals** for cached-scope attention, and derived sparse node/Helm chart projections. Signals currently cover empty-looking namespaces, elevated pod restarts, pod image pull failures, CrashLoopBackOff waiting states, unschedulable pods, unavailable Deployments, stale transitional Helm releases, abnormal Jobs/CronJobs, HorizontalPodAutoscaler warnings, empty ConfigMaps/Secrets, quota pressure, Service selector/endpoint health, Ingress backend Service/port/endpoint integrity, RBAC surface hints, PVC/PV node-bound storage, container/node resource pressure, and low-confidence potentially unused PVCs/service accounts when no cached pods exist in the namespace. Connectivity detectors are cache-only and evidence-aware: missing Pod labels, incomplete Service coverage, and unknown EndpointSlice observation suppress absence/failure claims rather than becoming zero matches or zero endpoints. Detectors populate a single in-memory signal store for the request; the store keeps the signal table plus a resource identity index, so a resource can have multiple signals and projections can retrieve signals by resource kind/name/scope/location without re-running detection. The JSON panel is `signals`. Each item carries a stable signal shape: `signalType`, resource identity (`resourceKind`, `resourceName`), scope (`scope`, `scopeLocation`), `severity`, `actualData`, `calculatedData`, confidence, section/filter key, focused-list hint (`focus.resource`, optional `focus.namespace`, `focus.filter`, and `focus.label`), and advisory text (`likelyCause`, `suggestedAction`). The panel also includes `signals.filters`, a backend-provided quick-filter list with IDs, labels, counts, category, and severity hints for severity, resource kind, signal reason, and the top namespaces with problems, so the UI does not need to hard-code every signal type. The response includes both a capped `signals.top` list for first-glance triage and `signals.items` for category drill-down in the UI. See response types in `internal/dataplane/dashboard.go`.

`GET /api/namespaces/{name}/insights` uses the same signal store for namespace-scoped views. It returns the sorted flat `signals` list plus grouped `resourceSignals`, allowing drawer sections to attach the exact signals for a ResourceQuota, HPA, PVC, Service, or other resource by identity.

Signal responses include a stable `historyKey`, first/last seen timestamps,
bounded distinct UTC observation days, and optional local acknowledgement
fields. The additive `observedDays7d`, `observedDays30d`, and `recurring` fields
provide refresh-resistant recurrence hints: they count days on which kview
observed the stable signal identity, not separate resolved incidents. Observation
days are retained for at most 30 days in the local dataplane history record.

Per-signal exclusion rules are applied centrally before signal history and all
downstream dashboard/list/detail projections. Rules support RE2 matching over
resource name, namespace, label values, and annotation values, plus label or
annotation existence checks. Matching metadata is retained only in typed in-memory
snapshots, so evaluation and preview remain cache-only without expanding list API
responses or the persistent cache; metadata-based matching resumes after the
corresponding list snapshot is refreshed. Annotation values used for matching are
not exposed in signal responses.
Signal acknowledgements are local operator metadata stored in the dataplane
persistence database, keyed by cluster/context plus `historyKey`. They do not
write Kubernetes annotations or require cluster mutation permissions.
`POST /api/dataplane/signals/ack` records an acknowledgement with an optional
comment; `DELETE /api/dataplane/signals/ack` clears it. Acknowledgements are
pruned with dataplane cache retention.

When persistence is enabled, acknowledgement changes become visible in memory
only after the local write commits. Replacing or resetting signal history for
one context must leave other contexts untouched. A failed replacement must
preserve the previous records both in memory and after reopening the database.

### Runtime signal suppression

Runtime suppression is applied in this fixed order:

1. detectors produce candidates from cached evidence;
2. effective signal policy and static per-signal exclusions remove disabled or
   excluded candidates;
3. signal history is observed and acknowledgement metadata is attached;
4. the backend computes the v1 state fingerprint;
5. active runtime suppression partitions the remaining signals;
6. every visible list, filter, page, counter, health, namespace, and resource
   projection is rebuilt from the visible partition.

This ordering is deliberate. A runtime-suppressed signal continues to update
history and recurrence, while a statically excluded candidate never records an
excluded observation. Runtime suppressions are context-local and non-inherited;
they are a dedicated store, separate from acknowledgements, static exclusions,
dataplane profiles, and global/context signal-setting overrides.

The v1 fingerprint is backend-computed from effective severity, canonical signal
and resource identity, and normalized structured evidence (`actualData` and
`calculatedData`, falling back to the reason only when structured evidence is
empty). Text normalization only collapses whitespace: otherwise, wording changes
change the fingerprint. This intentionally does not solve resource-name reuse
with identical evidence, and legacy/detail-only signals without a backend
fingerprint cannot use `until_changed`.

`snooze` records use fixed 3600- or 86400-second durations and server-owned UTC
Unix timestamps. A snooze is inactive at the exact `expiresAt` boundary.
`until_changed` remains active only while its valid v1 baseline fingerprint
equals the current fingerprint. Unsupported modes or versions, malformed or
expired records, changed/missing fingerprints, context cancellation, and load
failures all fail open: the signal remains visible. Legacy signals without a
backend-provided `historyKey` also remain visible and offer no runtime
suppression control.

Records are durable in a dedicated context-keyed bbolt bucket with a
length-prefixed key codec. Per-context operation locks serialize lazy load,
upsert, delete, replace/import, and in-memory publication around atomic bbolt
mutations; a failed lazy load is retried by the next operation. Successful
persistence pruning invalidates loaded suppression maps so retained records are
reloaded; failed pruning leaves memory unchanged. Malformed persisted/imported
entries are skipped rather than hiding signals. Optional comments are
Unicode-rune bounded at 2000 characters; browser transfer validation applies the
same 1024-rune `historyKey` limit as the backend.
The transfer layer accepts at most 10,000 active-context records.

The dashboard returns an exact `signals.suppressed` total and by-mode split
(`snoozed`, `untilChanged`) independently of visible filtering and pagination.
`signals.suppressedItems` is a separately sorted diagnostic sample capped at 500
rows. Namespace and resource projections use the same 500-row cap while their
`suppressedSignalCount` values remain exact; suppressed rows carry
`suppression.mode`, optional `expiresAt`, and optional `comment`.

Operator behavior and transfer procedures are documented in
[Dashboard And Signals](user/dashboard-and-signals.md) and
[Import / Export](user/import-export.md). Route and response ownership is in
[API_READ_OWNERSHIP.md](API_READ_OWNERSHIP.md#4-local-operator-knowledge-reads).

Signal observation history is manageable local operator state. Settings transfer
uses `GET /api/dataplane/signals/history/export` and
`POST /api/dataplane/signals/history/import`; imports validate timestamps and
retain no more than 30 distinct observation days per stable identity. `POST
/api/dataplane/signals/history/reset` removes either the requested `historyKey`
or all signal memory for the active context. Reset never mutates Kubernetes and
can only be undone by importing a previously exported transfer bundle.

Saved investigation snapshots are a separate local operator-knowledge store. They
are created from read-only signal investigation bundles, can be shown in resource
Notes, Search, and Activity, and can be transferred through Settings → Import /
Export via the explicit **Investigation snapshots** section. Snapshot transfer
uses the local `/api/investigations/snapshots` routes only; it does not write
snapshot metadata to Kubernetes objects and does not change dataplane snapshot
freshness or scheduler state.

---

## Signal detector registry

Dashboard signals are produced by a **detector registry** — a package-level slice of `dashboardSignalDetector` values in `dashboard_signal_detectors.go`. Each entry declares a primary `Type`, optional `AdditionalTypes` when one indexed pass emits several canonical signals, and a `Detect` function with the signature:

```go
func(now time.Time, namespace string, snapshots dashboardSnapshotSet) []ClusterDashboardSignal
```

`aggregateClusterDashboard` calls every registered detector for every namespace in scope and feeds all results into a single per-request `dashboardSignalStore`. The store indexes signals both by insertion order (for the flat `top`/`items` lists) and by resource identity key (`kind`, `name`, `scope`, `scopeLocation`) so namespace insights projections can look up the exact signals for a given ResourceQuota, PVC, or HelmRelease without re-running detection.

**Adding a new detector:**
1. Write a `detect<Name>Signals` function matching the signature above.
2. Append a `dashboardSignalDetector{Type: "snake_case_type", Detect: detect<Name>Signals}` entry to `dashboardSignalDetectors` in `dashboard_signal_detectors.go`. If one indexed detector emits several distinct canonical types, declare the rest in `AdditionalTypes` instead of repeating the cache join.
3. Add a `dashboardSignalDefinition` entry for every primary and additional type to `dashboardSignalDefinitions` in `dashboard_signals.go`. Definitions supply the UI filter label, `SummaryCounter` (which aggregate counter the signal increments, e.g. `"podRestartSignals"`), template `ActualData`/`CalculatedData` text, `LikelyCause`, `SuggestedAction`, and `Priority` (lower = shown earlier in filters; default 10 for unknown types). Registry tests enforce unique declared types and catalog coverage; downstream policy, history, acknowledgement, and exclusion use each emitted signal's actual `signalType`.

**Signal score:** the integer `score` field passed to `dashboardSignalItem` controls sort order within the triage list (higher = shown first, scale 0–100). The score is **not** exposed in the API response; it is used only for internal sorting before the capped `top` list is built.

**Thresholds:** signal detection thresholds (restart counts, job durations, quota ratios, etc.) are defined as named constants in `signal_thresholds.go`. The pod-restart threshold additionally reads from `dashboardSnapshotSet.restartThreshold`, which is set from `policy.Dashboard.RestartElevatedThreshold` at aggregation time, allowing per-cluster tuning without changing the detector code.

---

## Namespaces list and row enrichment

`GET /api/namespaces` returns the **namespaces snapshot** immediately with **`rowProjection.revision`** (and loading hints). Background work (scored subset, idle-gated) enriches rows; the UI polls **`GET /api/namespaces/enrichment?revision=…`** for merged rows. The browser-local NS Enrichment settings sync a process-local dataplane policy to the backend; settings change the dataplane policy, not the read ownership model.

Design constraints (see `internal/dataplane` for implementation):

- Enrichment targets are chosen from **hint-driven scoring** (focus namespace, favourites, recency), not a full alphabetical cluster walk.
- **Cap** on how many namespaces get enrichment and **limited parallelism**.
- **Idle gate:** enrichment starts only after API **user activity** has been quiet for a short window; polling the enrichment endpoint **does not** reset that timer.
- **Stable refresh:** a repeated namespace list refresh reuses the active enrichment revision when the list order and target set are unchanged. Refreshed base rows keep any already-enriched pod/deployment counts and restart signals.
- **Activity identity:** namespace row enrichment uses one stable activity ID per cluster instead of revision-numbered activity rows.
- **Opt-in sweep:** focused enrichment remains the default. When background sweep is enabled, the dataplane may add a small number of non-focused namespaces per idle cycle, constrained by per-cycle and per-hour caps, with one-worker default parallelism. This is intended as a slow radar sweep for large clusters, not a full immediate namespace scan.

List rows for **pods**, **deployments**, and workload controllers can include small **projection-derived** fields from snapshot DTOs in the list handler (`Enrich*ListItemsForAPI`) without extra kube calls.

---

## Observers

- **Activation:** `EnsureObservers` runs when the UI touches dataplane-backed endpoints for the **active** context (e.g. namespaces list)—so only actively used clusters pay observation cost by default.
- Namespaces and nodes observers refresh on an interval; state is coarse (`starting`, `active`, backoff classes, etc.) and transitions are logged under the **`dataplane`** runtime source.
- Observer intervals and enablement are policy-controlled. Manual profile keeps dataplane snapshots but disables observers and namespace enrichment.
- Optional **all-context background enrichment** can cycle slowly through kube contexts. It is disabled by default, bounded by interval and contexts-per-cycle caps, pauses on user activity/busy scheduler by default, and each context still follows its effective profile: manual stays quiet, focused keeps namespace/node snapshots warm, and wide/diagnostic can run their configured sweep.

---

## Policy settings

`GET /api/dataplane/config` returns the current process-local dataplane policy and `POST /api/dataplane/config` replaces it with a validated policy. The Settings UI owns persistence in browser `localStorage` and syncs the current policy to the running backend.

Current policy knobs include:

- profile: manual, focused, balanced, wide, diagnostic. Profiles are breadth/load presets over the same knobs rather than separate scanning systems: manual disables automatic work; focused keeps active/recent/favourite namespaces warm with sweep off; balanced adds a very slow idle sweep; wide broadens namespace coverage and background budget; diagnostic is intentionally high-load and may include system namespaces during sweep.
- snapshot TTLs per dataplane-owned list kind
- optional local persisted snapshot cache and max persisted age
- namespace and node observer intervals/backoff
- focused namespace enrichment: current/recent/favourite inclusion, caps, parallelism, idle quiet window, and stage toggles for namespace details, pods, deployments
- optional background namespace sweep: per-cycle cap, per-hour cap, re-enrich interval, idle gate, system namespace inclusion
- optional all-context background enrichment: disabled-by-default cross-context cycling, idle gate, busy-scheduler pause, context-per-cycle cap, and per-context profile/override behavior
- scheduler budget: per-cluster concurrency, transient retries, long-run snapshot activity threshold
- dashboard projection hints: restart threshold and signal limit
- metrics integration: enable/disable metrics.k8s.io polling, pod/node metrics TTLs, container near-limit threshold, node resource pressure threshold

Validation keeps hard bounds on all numeric controls so wide/sweep settings can increase observability without unbounded cluster scans.

---

## Metrics integration (metrics.k8s.io)

Real-time pod and node usage from the Kubernetes Metrics Server (`metrics.k8s.io/v1beta1`) is integrated as two additional dataplane snapshot kinds (`podmetrics`, `nodemetrics`) and a small set of enrichment helpers that overlay usage onto existing list/detail DTOs.

- **Capability:** `dp.MetricsCapability(ctx, contextName)` reports `Installed` (discovery shows the `metrics.k8s.io` API group) and `Allowed` (a SelfSubjectAccessReview against `pods.metrics.k8s.io/list` succeeds). The result is cached with a short TTL so list/detail handlers and the `/api/dataplane/metrics/status` endpoint share one probe per cluster.
- **Soft gate:** `policy.Metrics.Enabled` is an additional toggle on top of capability detection. The UI hides metric widgets unless the API is installed, RBAC allows it, **and** the operator has not turned the integration off in Settings.
- **Snapshots:** `podMetricsStore` (per namespace) and `nodeMetricsStore` (cluster-scoped) live on the plane. Both are marked `skipPersistence: true` so they bypass the bbolt cache.
  When concurrent callers join the same scheduler refresh, followers preserve the latest cached sample rather than writing their empty local result back into the store. Failed refreshes likewise retain stale samples with degraded metadata, preventing periodic CPU/memory gaps while keeping refresh failures visible.
- **Enrichment helpers** (in `metrics_enrich.go`) overlay usage onto already-fetched DTOs without an extra kube call:
  - `EnrichPodListItemsWithMetrics` adds aggregated pod-level CPU/memory and percent-of-request/limit using the pod-level `CPURequestMilli`/`CPULimitMilli`/`MemoryRequestBytes`/`MemoryLimitBytes` already populated by the pod resource layer.
  - `EnrichNodeListItemsWithMetrics` adds per-node CPU/memory and percent-of-allocatable using `NodeListItemDTO.CPUAllocatable` / `MemoryAllocatable`.
  - `MergePodDetailsUsage` and `MergeNodeDetailsUsage` overlay per-container or per-node usage onto detail responses using only cached metrics snapshots (no live fetch).
- **Projections:**
  - `NamespaceInsightsProjection` adds an optional `resourceUsage` block (cluster pod metrics rolled up per namespace).
  - `DashboardSummary` adds an optional `usage` panel (cluster-wide pod and node usage rollup) and exposes new signal counters `containerNearLimit` and `nodeResourcePressure`.
- **Signals:** two new detectors live in `dashboard_signal_detectors.go`:
  - `container_near_limit` (per-namespace) flags pods whose aggregated CPU or memory usage is above `policy.Metrics.ContainerNearLimitPct` (default 90%) of the aggregated limit. Pods without limits or without a matching metrics sample are skipped.
  - `node_resource_pressure` (cluster-scoped) flags nodes whose CPU or memory usage is above `policy.Metrics.NodePressurePct` (default 85%) of allocatable. Uses cached `nodeMetricsStore` only — never triggers a live fetch.

---

## List response metadata

Dataplane-backed **list** handlers use a shared envelope pattern (`active`, `items`, `observed`, `meta` with `freshness`, `coverage`, `degradation`, `completeness`, `state`). Tests in `internal/server` cover response shaping where applicable.
These read handlers accept optional `X-Kview-Context` so the UI can pin list and dashboard reads to the context that was active when the request was issued; missing headers fall back to the current active context.
When a snapshot returns usable items with a normalized transient/proxy/degraded error, handlers preserve the items and return the metadata state rather than discarding the payload.
The UI performs periodic background refresh for dataplane-backed list views and
the cluster dashboard; this advances snapshots/projections while keeping the
toolbar refresh mode off by default. List views use cheap revision polling
where available and run at most one full list fetch per visible list generation
at a time, so revision polling, forced dataplane refresh, and user-selected
refresh intervals do not stack concurrent full-list requests. Repeated revision
poll failures back off locally while preserving the last rendered rows.

---

## Known gaps (honest)

These are **intentional** current limits, not bugs:

- **`GET /api/helmcharts`** remains a direct read first, but can serve explicitly marked derived chart-name rows from cached Helm release snapshots when the direct cluster-scoped Helm catalog read is denied/unavailable.
- **Namespace raw detail** (`GET /api/namespaces/{name}`) remains a direct read for metadata/conditions/YAML, while drawer-oriented observability is projection-backed via `GET /api/namespaces/{name}/insights`.
- **Detail, events, YAML, relation** endpoints remain direct reads even when the **list** for that kind is dataplane-backed.
- A **uniform metadata envelope on every API** (including legacy list routes) is not guaranteed; that would be a product-wide decision.
