# What's New

This page is a curated summary of recent user-facing changes. It is meant for
the in-app Help view and website, while the full changelog remains in the
repository.

## Recent Highlights

- **v5.20.0 (2026-12-04):** Inspect **Storage Classes**, **Volume Attachments**,
  and **Pod Disruption Budgets**. Follow Pod-to-PVC-to-PV links, check volume
  attachments on demand, and open budgets matching a Pod's labels.
- Service **Endpoints** now shows backend addresses and ports, readiness,
  serving, and termination conditions, with links to reported Nodes and Pods.
  Unknown or partial coverage stays distinct from a complete, empty result.
- Inspect **API Services** and validating or mutating webhook configurations
  under **Extensions**. Follow a Pod's **Priority Class** or an Ingress's explicit
  **Ingress Class** link. These read-only views require Kubernetes permissions;
  webhook inspection does not contact or test destinations.
- Select up to 50 objects in supported lists and use **Actions** to review and
  confirm bulk operations. Supported workloads offer restart or scale, CronJobs
  offer suspend or resume, and many lists offer delete. Identity checks guard
  against replaced objects, with results shown per object.
- **Dashboard → History** separates chart **Type** from **Filter**, adds severity
  change bars and multi-tag Node and Namespace selection, and keeps series colors
  distinct and stable. Period-aware **Detail** includes 15-minute observations
  retained for the last day; missing observations remain gaps.
- Activate a History legend label to **View current signals** or inspect a
  related Node or Namespace. Signal results describe the current view, not the
  historical interval shown in the chart.
- **Settings → Dataplane → History** now uses one off-by-default **Record signal
  history** switch, preserving existing consent during upgrade. Choose 30- or
  90-day retention and **Retained size (MiB)**, defaulting to 256 MiB per context.
  Older hours expire when either limit is reached; disabling recording preserves
  stored data but hides graphs until re-enabled.
- Dashboard totals and signals appear progressively while saved cache data loads,
  with partial coverage marked. Compact, searchable signal filters show contextual
  counts, and verification times show the latest known evidence.
- Scaling and endpoint warnings require stronger evidence, and Ingress routes
  sharing an affected backend are grouped together. Reaching an HPA's maximum
  replica count alone no longer implies a scaling issue.
- CronJobs show **Schedule overdue** when cached evidence suggests an active Job
  overlaps a later scheduled time, with timing details and verified resource-map
  links. Job **Failed attempts** counts failed Pods without incorrectly treating
  a still-running Job as terminally failed.

## Full History

See [CHANGELOG.md](https://github.com/korex-labs/kview/blob/master/CHANGELOG.md)
in the repository for the complete release history.
