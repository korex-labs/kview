# Changelog

Release notes for kview are kept in this file. The format is newest first, with
each release summarizing user-facing changes from the previous tag.

## v5.21.0 - 2026-12-15

- Added read-only local terminals for supported kubectl and Helm inspection,
  bound to their original context and namespace. Explore resources, follow Pod
  or Deployment logs, inspect rollouts, and use bounded waits, command history,
  completion, and structured JSON/YAML output without a host shell.
- Added opt-in local MCP access for trusted agents to read cached signals and
  namespace inventory. Grants have per-context namespace scopes, expiry and
  revocation, with optional persistence across restarts. History counts and
  Resource Map relationships require separate, off-by-default read access;
  these tools do not trigger Kubernetes reads or cluster mutations.
- Added multi-container Pod logs with colored container prefixes and independent
  streams for up to eight regular, init or ephemeral containers. Filter hits
  are highlighted, and **Match context** shows nearby buffered lines without
  reconnecting. Improved JSON contrast and handling of live log bursts.
- Added **Download logs…** for selected containers and current, previous or both
  instances, with line and time limits. Single sources download as text and
  multiple sources as ZIP archives, with errors listed for omitted sources.
  Exports leave the live viewer running, enforce raw-byte limits and reject
  detected container restarts or invalid time intervals.
- Expanded **Dashboard → History** with directional additions and removals,
  distinct first-seen and reclassified changes, and expandable charts that keep
  their data and selections. Returning to History reuses charts after checking
  recording policy. Fixed period-change identities, historical time boundaries,
  and stale series under blocked filters; pending charts stay neutral.
- Made signal explanations more compact and included failing rollout Pods in
  workload evidence. **Priority / source → All** now pages through matching
  signals without a priority or recency cap, and namespace search includes
  matching namespaces beyond the current page. Hardened acknowledgement writes
  and scoped History changes against concurrent or partial updates.
- Added fullscreen Activity without restarting terminal sessions, plus clearer
  fullscreen actions, aligned drawers and improved keyboard focus restoration.
  Pod actions remain bound to their originating context; terminal cleanup and
  session refresh discard obsolete connections and results. Job debugging now
  guards stops by object identity, cleans up failed starts and bounds output
  while preserving final status.
- Added **Cluster details** with context information and a credential-free
  kubeconfig template. Port forwarding now offers **Use a free port** after an
  explicitly chosen local port conflicts, leaving the retry under user control.
- Streamlined Settings editing with title-based card reordering, explicit add
  dialogs and confirmed resets. Pending History edits survive tab changes, and
  namespace favourites update without reloading the list. Added seasonal header
  logos and occasion tooltips, enabled by default with an Appearance opt-out.
- Clarified filtered, empty and unavailable list states, Dashboard search and
  History feedback, and drawer recovery actions. Pod details preserve error
  status and offer in-place retry; Secret and ConfigMap key views preserve raw
  values. Unified shared action controls and restored search focus after clearing
  Event and Signal filters.
- Migrated Helm release management and recovery to Helm 4.3.3. Local Helm
  inspection now pages through metadata in large namespaces, bounds storage
  reads and rejects incomplete release output. Cluster clients use one
  configuration generation per operation, and dataplane scheduling reclaims
  cancelled work without sharing runner slots incorrectly.
- Refreshed Kubernetes, Go and UI dependencies and pinned CI actions, with
  Go 1.27.5 and Node.js 26.15.0 build toolchains. Builds verify command-catalog
  parity and fresh UI assets before embedding; browser-test settings are isolated
  from normal builds, and vulnerability-scan caches track Go version and platform.
  Release-note tooling accepts an optional local Codex model catalog.
- Expanded regression coverage for context and session ownership, logs, History,
  Secrets, cache rollback, launcher modes and offline MCP/API contracts. CI adds
  bounded affected Go and mounted UI tests after baseline checks, with offline
  Node checks separated from browser capture workflows. Hardened read-only
  screenshot capture and identity sanitization.
- Refreshed resource, Signals and History screenshots and in-app Help, documented
  local API contracts with OpenAPI route coverage checks, and reorganized the
  README around operator workflows. Consolidated contributor guidance, clarified
  read ownership and terminal lifetimes, and retired the public roadmap.

## v5.20.0 - 2026-12-04

- Expanded resource inspection with read-only Storage Classes, Volume Attachments,
  Pod Disruption Budgets, API Services, and admission webhook configurations.
  Follow links from Pods to claims, volumes, priority classes, and matching
  disruption budgets, or from Ingresses to their explicit Ingress Class.
  Related drawers preserve the return path to the original object and tab.
- Added Service endpoint inspection with backend addresses and ports, independent
  readiness, serving, and termination conditions, and links to reported Nodes and
  Pod targets. Partial results and unavailable EndpointSlice coverage remain
  distinct from a complete, empty endpoint list. Added native API support for
  the new resource inspection workflows.
- Added confirmed bulk actions for up to 50 explicitly selected resources in one
  context: delete on supported lists, rollout restart and scale on supported
  workloads, and suspend or resume CronJob schedules. Object identity guards
  protect against same-name replacements; results report success or failure per
  object, and read-only mode blocks changes.
- Expanded **Dashboard → History** with separate chart type and filter controls,
  severity change bars, multi-tag Node and Namespace filters, and distinct,
  stable series colors. Period-aware detail includes retained 15-minute trends
  for the last day; legend actions open current matching signals and related
  resources without presenting them as historical snapshots.
- Simplified History setup to one off-by-default **Record signal history** switch.
  Existing settings migrate with recording enabled only where both former
  switches were effectively on. Added **Retained size (MiB)** per context,
  defaulting to 256 MiB, alongside 30- or 90-day retention; the first limit reached
  removes older hours while preserving the newest available history.
- Reduced History storage and long-range query memory use, compacted stored
  signal state, and improved diagnostics for rejected writes. Missing evidence
  stays unknown, and the retained-payload limit does not imply a matching
  physical database file size.
- Made Dashboard totals and signals available progressively during startup cache
  restoration, with partial coverage shown explicitly. Deferred speculative
  background reads while saved snapshots load to reduce competing startup work.
- Replaced crowded Dashboard signal chips with compact, searchable filter menus
  and contextual counts across pages. Improved the displayed latest known signal
  verification time, namespace dropdown sizing, shared dropdowns, and scrollbars.
- Tightened signal evidence: HPA upper-limit warnings require controller-reported
  scaling limits, and endpoint warnings distinguish absent endpoints from all
  endpoints being unready. Ingress routes sharing an affected backend are grouped
  together, reducing duplicate noise.
- Added **Schedule overdue** evidence for CronJobs with an active Job extending
  past a later scheduled time, with schedule timing and links to verified Job or
  Pod maps. Overdue evidence indicates possible overlap, not proof of a skipped
  run. Job **Failed attempts** now distinguishes failed Pods from a terminally
  failed Job, including while a Job is still running.
- Fixed Helm resource navigation to offer supported drawers only and preserved
  the active map theme after upgrading React Flow. Refreshed Kubernetes,
  frontend runtime and tooling, and GitHub Actions dependencies, including
  security-analysis infrastructure, and restored project checks.
- Expanded regression coverage for resource inspection, bulk actions, CronJob
  evidence, signal filters, startup restoration, and History migration,
  retention, and long-range queries. Updated in-app Help and engineering
  documentation, retired iteration plans, and focused the roadmap on open work.

## v5.19.0 - 2026-11-22

- Added opt-in **Dashboard → History** with Severity, Signal types, Nodes, and
  Namespaces trends derived from the same cached evidence as Dashboard signals,
  without extra Kubernetes reads. Charts offer period and detail controls,
  rankings, custom selections, persistent preferences, and legend statistics.
- Added server-side History settings with global defaults, per-context overrides,
  separate collection and signal-identity consent (both off by default), and
  30- or 90-day retention. Disabling collection preserves stored history;
  settings failures are isolated so the rest of kview can still start.
- Improved history interpretation across sparse observations and restarts:
  changes distinguish snapshot differences from first-seen signals, missing
  evidence remains unknown, and last-known counts retain degraded coverage.
  Rankings include all severities, with retained transition diagnostics for
  troubleshooting incomplete evidence rather than treating gaps as resolution.
- Improved Pod logs with automatic loading, **Current** and **History** sources,
  separate **Follow**, visible retry controls, and saved line-count, JSON, and
  wrapping preferences. Workload Pod rows now open logs directly. Previous logs
  cover only the last terminated container instance when Kubernetes retains it;
  stream lifecycle and Pod identity checks guard against obsolete reads.
- Added shared, persistent text-size controls for read-only code/YAML, Pod and
  runtime logs, and YAML diff previews, without reconnecting log streams.
- Added section-by-section JSON import previews for transfer bundles, full
  profiles, and raw settings, with selectable changes, redacted differences,
  normalization warnings, and explicit **Apply**. Improved failed-read retries,
  cancellation, and partial-failure handling while preserving unrelated edits.
- Refreshed namespace inventory when opening the selector while keeping existing
  options usable. Guarded Service and Ingress drawer requests against stale
  results and included NetworkPolicies in namespace summary coverage metadata.
- Kept saved investigation triage out of running work and cancelled obsolete
  investigation requests. Saved snapshots remain available through Notes and
  search for follow-up.
- Improved resource-map node distinction in both themes, unified themed native
  scrollbars and tab styling, and refined narrow-screen tab navigation, compact
  controls, drawer spacing, and event controls.
- Refreshed Go, Kubernetes, frontend, test-tooling, and GitHub Actions dependencies
  and build toolchains. Resolved Go security and lint findings, hardened dependency
  audits, retained a scoped minimatch fix, and removed a withdrawn audit exception.
- Expanded regression coverage for history, logs, import previews, namespace and
  drawer request lifecycles, and shared UI controls. Simplified internal settings,
  navigation, and resource-handler ownership, and updated in-app Help, history
  architecture, API, and security documentation.

## v5.18.0 - 2026-10-22

- Expanded Helm release maps to follow up to two cached ownership hops from
  manifest resources, connecting workloads to ReplicaSets, Jobs, and Pods.
  Added expandable Pod samples, workload history controls, and clearer coverage
  and truncation warnings for bounded maps.
- Added cached resource search filters for kind, namespace, context, name,
  health, status, signals, and attention, with removable inline filter chips.
  Search now shows the current namespace first, preserves successful results
  when another page fails, and supports separate retries and pagination.
- Added keyboard-accessible **Map** entries for supported search results to
  open a resource's map directly while preserving its context and identity.
- Stabilized resource-map layouts and parallel relationships, grouped observed
  leaf Pods by exact owner, and retained resource navigation and relationship
  evidence in a simplified layout fallback when automatic layout fails.
- Improved startup and browsing with persisted cache data by restoring the
  requested list before loading other saved snapshots in the background.
  Restored rows remain stale until refreshed, and maps and Dashboard totals
  may show partial coverage while background loading continues.
- Reduced initial UI loading work by deferring syntax highlighting, search
  drawers, and terminal views, and improved static asset delivery with gzip,
  cache validation, and bounded browser caching.
- Added optional installation statistics and a one-time invitation with
  independent, off-by-default controls for statistics and update checks.
  Statistics consent stays in the browser and reports a random installation
  identifier and version without cluster or resource data. Release checks now
  use cached proxy metadata with a GitHub fallback; development builds can
  fetch metadata without misleading update notices.
- Refreshed Go, Helm, frontend, tooling, and GitHub Actions dependencies, updated
  Go and build-image CA trust for the eMudhra mitigation, and added Cloudflare
  Worker/D1 infrastructure for release metadata and installation statistics.
- Expanded regression coverage for maps, search, cache restoration, asset
  delivery, and statistics consent; fixed test cleanup error handling while
  preserving synchronization assertions. Bounded routine verification resource
  use and updated in-app Help, privacy, deployment, and performance documentation.

## v5.17.0 - 2026-09-26

- Upgraded resource maps to interactive graphs with pan, zoom, fit controls,
  keyboard-accessible relationship details, and clearer rollout history. Added
  Helm release maps that connect manifest resources to cached availability and
  resource drawers, with explicit unknown and partial coverage states.
- Added optional, off-by-default **Live** updates for Pods, Deployments, Stateful
  Sets, Daemon Sets, Replica Sets, Jobs, and Cron Jobs. Updates follow the active
  kind and namespace, preserve browsing state for the same resource instance,
  and show reconnecting, paused, or blocked states with clearer guidance.
- Added **Refresh** controls for Pod and workload tables when Live is off,
  preserving filters, selection, scroll, and open drawers. Pod status now loads
  independently of metrics, and startup opens the interface while namespace
  inventory loads in the background, with a retry action when needed.
- Added shared **Explain** dialogs for resource lists, Dashboard dataplane data,
  and Kubernetes resource maps to clarify cache freshness, coverage, and runtime
  state without triggering Kubernetes reads.
- Expanded custom-resource inspection with read-only **Spec** and **Status**,
  generation evidence, and independently loaded, identity-checked Events. Added
  browsing by exact served kind/version with Kubernetes printer columns and
  manual pagination, plus clearer partial results and restricted-access discovery.
  Corrected health summaries to distinguish current failures from stale or
  unrecognized readiness evidence.
- Added guarded Helm recovery previews and confirmed deletion of an eligible
  latest pending-upgrade or pending-rollback revision Secret, with fresh history,
  permission, and identity checks. Recovery removes one history record; it does
  not roll back or uninstall resources. Integrated release drawer sections and
  improved chart catalog loading with an explicitly marked cached fallback.
- Improved narrow-drawer navigation with tab scroll arrows and a **More** menu.
  Pod drawers group metadata and YAML under **Object**, preserving configured
  shortcuts to each view.
- Fixed Pod terminal focus being stolen by resource-list updates and made
  **Terminal** open the only running container directly, keeping the chooser
  for pods with multiple running containers.
- Refreshed compatible Go and frontend dependencies, fixed Go lint findings,
  and strengthened regression coverage for Live updates, custom resources,
  Helm recovery, and startup behavior, including more stable workload Live tests.
- Updated in-app Help and engineering documentation for the new workflows,
  cache and permission limits, and release-readiness verification. Fixed the
  release-note helper to honor the configured model or an explicit override,
  with regression tests for model forwarding and failure handling.

## v5.16.0 - 2026-08-31

- Added cache-derived resource maps in resource drawers, giving operators a
  clearer way to inspect related objects and rollout shape directly from the
  browsing workflow.
- Added full-screen resource drawers so complex resource details and maps can
  be reviewed with more room during investigation.
- Improved resource-map presentation by compacting deployment rollout history,
  making busy rollout views easier to scan.
- Added connectivity detection with runtime suppression in dataplane signals,
  reducing misleading signal noise when cluster or API connectivity is
  interrupted.
- Aligned dashboard signal memory hints more closely with the current signal
  workflow, improving guidance when reviewing saved signal context.
- Added native desktop application icons for packaged builds, improving fit and
  recognition on installed desktop environments.
- Strengthened release and security maintenance with reproducible audit checks,
  published scorecard results in code scanning, targeted vulnerability patches,
  and refreshed Go, Kubernetes, Helm, nanoid, and frontend dependencies.
- Tightened release hygiene with aligned Go formatting and lint checks, plus
  documentation fixes for Help changelog links.

## v5.15.0 - 2026-08-05

- Added native Pod Debug sessions for supported Linux pods, so operators can
  launch an ephemeral debug container from the pod drawer and attach to it in
  the Activity Panel without leaving kview.
- Expanded workload debugging with a guided pod debug dialog and optional
  **Open debug run** flows for Job reruns and CronJob manual runs, bringing
  live timeline, log, and event feedback into the same workflow.
- Added configurable keyboard shortcuts with preset keymaps, searchable action
  bindings, validation for collisions and reserved combinations, and support
  for carrying shortcut preferences through settings transfer and profiles.
- Added per-signal exclusion rules in Dataplane settings, including preview
  support and quick exclusion entry points from signal rows, so expected noise
  can be suppressed without hiding other signal types.
- Tightened dashboard signal presentation by compacting labels and separating
  signal and dataplane views more cleanly, improving scanability while keeping
  the underlying dashboard workflow intact.
- Refined the internal UI and dataplane structure around dashboard, settings,
  pod, and snapshot management paths to reduce maintenance hotspots without
  changing the overall product model.
- Refreshed audited Go, npm, frontend-tooling, Playwright, and GitHub Actions
  dependencies to keep the release and CI stack current.
- Expanded automated coverage across pod debugging, keyboard customization,
  signal exclusions, dashboard behavior, backend HTTP handlers, and related
  help content, while also updating in-app documentation for the new operator
  workflows.

## v5.14.1 - 2026-07-24

- Fixed desktop startup reliability for native webview builds by ensuring the
  application window launches on the main thread, avoiding startup failures on
  platforms that require UI creation from the primary process thread.
- Added targeted startup test coverage around native window launch behavior to
  help catch desktop initialization regressions earlier in release
  verification.
- Documented future in-cluster deployment options in the architecture notes to
  guide upcoming deployment and authentication planning work.

## v5.14.0 - 2026-07-23

- Added saved investigation snapshots so operators can keep local copies of
  signal investigations and reopen them later without rebuilding the same
  context from scratch.
- Surfaced saved snapshots across resource drawers, search, and activity views,
  making saved investigation context easier to find while moving between
  browsing and triage workflows.
- Improved signal continuity by showing recurring observation history and
  linking current signals back to saved decisions, helping operators understand
  whether an issue is repeating and what was decided previously.
- Added transfer and reset support for signal memory, and included saved
  snapshots in settings transfer bundles so investigation state can move more
  cleanly between environments and profiles.
- Fixed investigation reopening and dataplane refresh behavior so saved
  snapshots reopen more reliably and joined refreshes keep previously collected
  metrics intact.
- Updated Kubernetes compatibility and release infrastructure by migrating
  service endpoint handling to `EndpointSlice`, publishing desktop webview
  binaries, adopting native TypeScript 7 typechecking, and refreshing core
  toolchain and dependency maintenance.
- Tightened release verification and project maintenance with CI isolation for
  lint and TypeScript compatibility plus targeted dependency refresh work.

## v5.13.0 - 2026-06-24

- Unified saved views across the dashboard and resource lists so operators can
  move between signal triage and list workflows with one shared saved-view
  collection, consistent picker controls, and inclusion in settings transfer
  bundles and full profile backups.
- Added local resource notes surfaced in drawers, activity tabs, and resource
  lists, making it easier to keep per-resource operational context visible
  while browsing the cluster.
- Expanded dataplane visibility with adaptive scheduler health, namespace sweep
  coverage, and pressure-aware polling and snapshot freshness, helping
  operators understand when background enrichment intentionally slows down
  under load.
- Improved failure triage and search context by surfacing stronger signals for
  image pull failures, CrashLoopBackOff states, unschedulable pods, unavailable
  deployments, and richer cached search matches.
- Added `--version` and `-version` CLI flags so packaged binaries can print the
  resolved build version without starting cluster initialization.
- Fixed dataplane and profile reliability by keeping signal timestamps and
  short-TTL metrics snapshots steadier, aligning namespace signal summaries with
  dashboard detectors, preserving app state in full profile backups, and
  avoiding routine custom-resource warmup churn.
- Refreshed the audited npm lockfile and added targeted dataplane and frontend
  test coverage around adaptive TTLs, scheduler health, namespace sweep
  progress, search, notes, saved views, and settings persistence.

## v5.12.0 - 2026-06-16

- Added saved resource views so operators can return to frequently used list
  setups more quickly, with broader backend-driven view policies keeping quick
  filters, default sorting, labels, and action presentation more consistent
  across resource types.
- Expanded resource drawer workflows with tags and Resource Macros, including
  tag automation support so repeated tagging conventions can be applied more
  efficiently while investigating live resources.
- Added operator and dashboard settings profiles, making it easier to switch
  between different working setups for cluster browsing and signal triage.
- Improved keyboard navigation reliability by introducing explicit focus scopes
  and routing drawer and Help escape handling through the shared keyboard
  system, making layered UI surfaces behave more predictably.
- Added backend resource descriptors and focused resource navigation to tighten
  the handoff between lists, drawers, and signal-driven investigation flows.
- Fixed remembered dashboard signal views and overlapping dataplane list
  polling, reducing view reset surprises and unnecessary background refresh
  contention.
- Refreshed Go and UI dependencies, stabilized targeted frontend and
  custom-resource tests, and continued documentation planning work for keyboard
  focus and the broader product roadmap.

## v5.11.0 - 2026-06-13

- Added policy resource views for NetworkPolicies, ResourceQuotas, and
  LimitRanges, with policy drawers linked into the broader namespace and signal
  investigation workflow.
- Expanded custom resource workflows with a more capable list and drawer
  experience, including cleaner browsing, stronger action parity, and support
  for viewing Helm chart version manifests where available.
- Added guarded YAML patch application for supported resources so live updates
  are reviewed and confirmed more safely before changes are sent to the
  cluster.
- Unified header search and command entry into a single workflow and refined
  global search autocomplete behavior, making navigation and command access
  more consistent.
- Improved drawer signal ranking so important attention states surface more
  clearly, refreshed settings section presentation for a more consistent UI,
  and pulled in maintenance dependency updates to keep the release current.

## v5.10.0 - 2026-05-29

- Added a signal investigation workflow so operators can open **Investigate
  signal** from dashboard, namespace, and resource signal surfaces to review
  targeted Events, YAML, Pod log helpers, related signals, and a copyable
  Markdown debug bundle in one place.
- Added Resource Macros and Dynamic Links, letting teams define reusable links
  from manually scoped values plus resource names, labels, and annotations,
  then open those links directly from supported resource drawers.
- Kept signal action controls on one row across signal tables and attention
  banners, making acknowledgement and investigation actions easier to scan
  during triage.
- Expanded release coverage for the new investigation and macro workflows with
  backend, dataplane, and frontend tests, and added in-app Help content for
  Resource Macros and Dynamic Links.
- Refreshed Go and npm dependencies and tightened backend log stream cleanup to
  keep the release current and the investigation helpers more robust.

## v5.9.0 - 2026-05-18

- Expanded dashboard signal filtering so operators can narrow attention by
  namespace groups, newest detections, and tagged resources directly from the
  main cluster workflow.
- Improved dashboard loading during warmup and context switches, avoiding empty
  or zeroed dashboard states and clearing loading indicators more reliably
  after retries.
- Fixed pod metrics presentation so zero values still render as gauges, keeping
  low-usage workloads readable instead of looking missing.
- Polished signal and tag affordances in the UI by rendering inline hint icons
  more cleanly and preserving namespace tag assignments more reliably.
- Reduced release-build churn for embedded UI assets, refreshed dependencies,
  and added targeted screenshot coverage to strengthen release verification.

## v5.8.0 - 2026-05-12

- Added an in-app Help view with bundled end-user documentation, so guidance
  for navigation, signals, settings, workflows, and safety is available
  directly inside kview.
- Added a guarded CronJob suspend/resume action in workload drawers, with clear
  messaging that Helm or other reconcilers may overwrite the temporary change.
- Improved CronJob attention signals in resource lists by surfacing missing
  recent successes and latest warning events earlier in the browsing flow.
- Refreshed embedded web assets and documentation packaging so shipped builds
  include the new Help experience and current help content.
- Expanded help coverage and release-note support in the docs workflow, with
  verification for Help content, state wiring, and CronJob action behavior.

## v5.7.2 - 2026-05-11

- Fixed resource tag table column resizing so width adjustments persist more
  reliably while browsing tagged resources in the UI.

## v5.7.1 - 2026-05-11

- Fixed dataplane scheduler resource kind formatting so scheduler-related
  resources display with clearer, more consistent names across the interface.

## v5.7.0 - 2026-05-11

- Added resource tags in the UI so teams can identify and scan important
  objects more quickly across views.
- Expanded signal workflows with combined dashboard filters and local signal
  acknowledgements, making it easier to narrow noisy result sets and track work
  in progress without leaving the cluster view.
- Improved settings portability with section-level import and export, and
  unified action controls across the interface for a more consistent workflow.
- Accelerated custom resource browsing by caching custom resources in the
  dataplane and improved navigation to problem resources within namespaces.
- Fixed log streaming to surface websocket errors directly, reducing silent
  failures during live investigation.

## v5.6.0 - 2026-05-07

- Improved settings and key-value presentation to make configuration details and
  resource metadata easier to scan in the UI.
- Added namespace signal filter options on the dashboard for faster isolation of
  workloads that need attention.
- Flagged node-bound persistent volumes and claims in dataplane-backed storage
  views to surface placement constraints more clearly during investigation.
- Refreshed the embedded dashboard assets and upgraded core UI dependencies,
  including React, Material UI, TypeScript, Vite, ESLint, and xterm, for a more
  current and stable frontend stack.
- Strengthened release infrastructure with updated dependency automation plus
  security and CodeQL workflow improvements, including code scanning
  remediation and reduced permission scope noise in CI.

## v5.5.2 - 2026-05-06

- Reduced background polling overhead and added diagnostics capture to improve
  performance visibility while lowering idle refresh noise.
- Loaded pod namespace metrics immediately and lazy-loaded the settings view for
  faster access to key resource data and a lighter UI startup path.
- Fixed release and install reliability by resolving the `go install` version
  flow used for distributed builds.

## v5.5.1 - 2026-05-06

- Fixed release packaging so shipped builds consistently include the latest
  embedded UI assets and committed frontend build output.
- Improved release reliability for installed binaries by aligning the embedded
  interface with the expected application version.

## v5.5.0 - 2026-05-05

- Added all-context background enrichment so dataplane insights can keep filling
  in across contexts while selected-context reads and streams stay pinned to the
  active cluster for safer navigation.
- Expanded keyboard-first workflows with shortcuts, resource-view and workflow
  navigation, and settings to control keyboard preferences directly in the UI.
- Improved cluster browsing with smart namespace sorting, sortable namespace
  favourites, severity-grouped quick filters, collapsible sidebar sections, a
  more consistent drawer/action layout, and persisted activity panel state.
- Added resource and settings icons across navigation and details, refined the
  activity panel, and improved responsive truncation hints for denser screens.
- Strengthened release and quality workflows with read-only real-cluster
  Playwright coverage, keyboard help tests, reused Docker release toolchains,
  installable `go install` releases, and release documentation updates.

## v5.4.0 - 2026-04-29

- Added custom resource browsing with Helm deep-links, giving operators a broader
  path from CRDs and custom resources into related Helm context.
- Refined namespace lists, dataplane chips, cron schedule hints, event panels,
  pod environment value display, drawer actions, YAML folding, and attention
  signal presentation.
- Added versioned dataplane policy bundles, context overrides, bbolt cache
  migrations, and scoped settings for global versus context-specific dataplane
  behavior.
- Made the Docker toolchain the default build path, added GitHub Actions checks,
  coverage artifacts, repository contribution/security templates, Dependabot
  grouping, and a golangci-lint baseline.
- Improved Go, session, stream, port-forward, job-debug, and UI test coverage,
  and fixed lint, transient loading, settings, policy synchronization, and Go
  module path issues for v5 releases.

## v5.3.0 - 2026-04-25

- Added guarded live YAML editing with validation, safeguards, risk analysis, and
  normalized YAML views across more resources.
- Added smart collapsible YAML blocks and deep HPA drawer links for namespaces
  and targets.
- Added signal history freshness tracking with first-seen and last-verified UI.
- Captured final logs for short-lived job debug pods.
- Unified chip styling, aligned gauge colors with the chip theme, stabilized
  frontend tests, and applied safe npm maintenance updates.

## v5.2.0 - 2026-04-23

- Added CronJob and Job run support with optional realtime debug.
- Added user settings for signal thresholds and moved those thresholds into
  dataplane policy.
- Added persisted cache purging once entries are older than the configured TTL.
- Refactored namespace enrichment into dataplane settings.
- Improved backend connection error handling and offline UI behavior.

## v5.1.0 - 2026-04-22

- Refactored the cluster dashboard UI and startup flow, including a loading
  dialog and faster perceived startup.
- Added pod metrics and drawer resizing with persisted settings.
- Introduced signals-first drawers and `AttentionSummary` across Kubernetes
  resource details, with backend-driven list/detail status and signal parity.
- Added per-resource dataplane signal endpoints and promoted pod/deployment
  drawer warnings to backend signals.
- Improved linked-resource visibility, HPA list status, drawer layouts, and
  Helm release history scrolling.

## v5.0.1 - 2026-04-20

- Fixed initial resource loading into the UI during startup.
- Applied minor UI normalization and polish.

## v5.0.0 - 2026-04-19

- Rebranded the project and module references to `korex-labs/kview`.
- Fixed namespace enrichment and persistent cache settings.
- Fixed smart filter resource selection based on resource scope.

## v4.2.0 - 2026-04-19

- Moved HorizontalPodAutoscaler handling into the backplane.
- Unified gauge graph presentation and refined HPA signal display.

## v4.1.0 - 2026-04-18

- Added HorizontalPodAutoscaler resource support and HPA dashboard signals.

## v4.0.0 - 2026-04-17

- Added derived projections and migrated dashboard signal handling to a signal
  store.
- Added optional latest-release checks against GitHub releases.
- Improved terminal sizing, terminal color support, YAML code block layout, and
  dataplane search UX.
- Reorganized Kubernetes resource packages, promoted shared API shape types, and
  extracted dashboard, namespace signal, formatting, polling, and layout helpers.
- Removed legacy/duplicate UI paths and updated documentation.

## v3.6.0 - 2026-04-10

- Added namespace events to the namespace details drawer.
- Added dataplane stats and expanded cluster dashboard pagination, search, and
  attention handling.
- Enriched ingress, service, PVC, cluster-scope, ClusterRole, and
  ClusterRoleBinding detail/list surfaces.
- Improved observers, namespace list enrichment, and dashboard behavior.

## v3.5.0 - 2026-04-09

- Enriched the namespace details drawer for better observability.

## v3.4.0 - 2026-04-09

- Added Helm release rollback.
- Added version information in the sidebar and a project FAQ.
- Improved cluster dashboard UI polish.

## v3.3.0 - 2026-04-08

- Improved cluster dashboard hotspot prioritization, especially for pod restart
  signals and restart-by-day counts.

## v3.2.0 - 2026-04-08

- Added optional persistent dataplane cache storage.
- Added dataplane cache search and fixed cache restore on startup.
- Further improved dataplane search and dashboard behavior.

## v3.1.1 - 2026-04-08

- Added `--config` to override `KUBECONFIG`.
- Moved Kubernetes actions into their own package.
- Added application log and favicon assets.
- Updated documentation for auth dependencies and Windows setup.

## v3.1.0 - 2026-04-08

- Fixed a concurrent map write bug in policy handling.
- Fixed GitHub Actions deprecations, build warnings, and dependency bumps.

## v3.0.1 - 2026-04-08

- Fixed GitHub release workflow issues.

## v3.0.0 - 2026-04-08

- Added the read-side dataplane foundation with scheduler-mediated reads,
  normalization, capability learning, observers, snapshots, projections, and
  runtime-visible refresh activity.
- Backed namespace summaries and the cluster dashboard with shared dataplane
  snapshots, freshness, coverage, and projection metadata.
- Migrated many resources, including service accounts, roles, role bindings,
  Helm releases, and nodes, onto dataplane-backed reads.
- Added persistent cache search, user settings, custom commands, custom actions,
  force delete, connectivity handling, offline mutation protection, and richer
  Activity Panel behavior.
- Added Docker build and GitHub release workflow support.

## v2.2.1 - 2026-03-15

- Updated documentation.

## v2.2.0 - 2026-03-14

- Refactored the React UI structure, resource actions, list/table shell, drawer
  layout styling, and shared style tokens.
- Improved TypeScript type safety and removed unused UI code.
- Improved API token handling by preferring Authorization headers over normal
  query strings.
- Improved backend runtime logging and frontend API error handling.
- Added a minimal quality and safety net without changing product behavior.

## v2.1.1 - 2026-03-14

- Updated and adjusted documentation.

## v2.1.0 - 2026-03-14

- Heavily refactored and polished the UI/UX.
- Improved session handling and Activity Panel behavior.

## v2.0.1 - 2026-03-14

- Added port forwarding and RBAC handling improvements.
- Fixed terminal behavior after RBAC changes.

## v2.0.0 - 2026-03-13

- Added the context-safe capabilities/actions scaffold and hardened API errors.
- Implemented guarded mutations for deployments, Helm releases, workloads,
  networking resources, ConfigMaps, Secrets, and other supported resource kinds.
- Added the frontend mutation framework and common action components.
- Added light/dark theme support, the Activity Panel, runtime logs, session
  foundation, terminal sessions, and optional webview builds.
- Updated README, architecture, planning, and AI collaboration documentation for
  the completed mutation and runtime milestones.

## v1.0.0 - 2026-02-13

- Established the initial local Kubernetes UI with read-only exploration for
  pods, deployments, services, ingresses, ReplicaSets, Jobs, CronJobs, nodes,
  namespaces, ConfigMaps, Secrets, StatefulSets, DaemonSets, PVCs, PVs, RBAC
  resources, Helm releases, CRDs, and resource quotas.
- Added dense tables, quick filters, drawer-based detail views, YAML/events/logs
  surfaces, and shared drawer/list UI primitives.
- Added cross-resource navigation for workload rollouts and Pod/Service/Ingress
  relationships.
- Added kubeconfig loading semantics, multi-context authentication fixes, a
  connection error banner, soft health warnings, namespace overview, and quota
  usage gauges.
- Added the UI/UX guide, roadmap, milestone system, and AI collaboration
  contract.
