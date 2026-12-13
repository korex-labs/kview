# Architecture

This document states **core architectural rules** for kview. It guides developers and tooling; treat it as a contract alongside the code.

---

## Product shape

kview is a **local, single-binary** application: Go backend embeds the React UI (`go:embed`). No external services are required for normal operation.

---

## Local-first

The API and UI run in-process. Cluster access uses the operator’s kubeconfig and respects **Kubernetes RBAC** end to end.

Authentication is delegated to Kubernetes `client-go` and the selected
kubeconfig. If the kubeconfig uses an `exec` auth plugin, kview runs the command
declared there, such as `kubectl`, `kubelogin`, a cloud-provider CLI, or another
configured helper. Those commands must be installed and available on `PATH` in
the environment where kview runs.

Local mode remains the current product default. A future optional in-cluster,
multi-user deployment is explored in
[IN_CLUSTER_AUTH_ARCHITECTURE.md](IN_CLUSTER_AUTH_ARCHITECTURE.md). That design
keeps application authentication, Kubernetes user identity, RBAC authorization,
and shared-dataplane access as separate security boundaries; it does not describe
currently implemented behavior.

---

## View-first UI

The product prioritizes **resource visibility** (inspection, debugging, operational clarity) over batch automation. See [UI_UX_GUIDE.md](UI_UX_GUIDE.md) for UI contracts.

---

## Drawer-based exploration

Lists stay visible while a **drawer** shows resource context. Navigation is list → row → drawer, with cross-resource links opening further drawers.

---

## Backend (summary)

- HTTP API (chi), embedded static UI
- `client-go` for Kubernetes
- Generic mutations: `POST /api/actions` via a central **ActionRegistry**; resource mutation handlers live under `internal/kube/actions`. Specialized runtime/session workflows such as Pod Debug use explicit session endpoints when mutation, lifecycle waiting, and streaming must share backend-owned orchestration.
- Capability detection: `POST /api/capabilities` and read access checks via `POST /api/auth/can-i`
- **Read-side dataplane** under `internal/dataplane`: snapshots, scheduler, observers, projections, and optional `metrics.k8s.io` integration (see [DATAPLANE.md](DATAPLANE.md))
- **Runtime**: activities, sessions, terminals, port-forwards, structured logs

---

## Frontend (summary)

- React, Vite, TypeScript, MUI
- Shared components, **design tokens** for spacing/typography/color (avoid one-off inline styling where tokens exist)
- Capability-aware action rendering
- Drawer content and tab order follow the **signals-first** contract in [UI_UX_GUIDE.md](UI_UX_GUIDE.md): operational signals/problems first, metadata/YAML in lower-priority tabs

---

## Reusable components

Repeated UI patterns should be **extracted** (tables, drawers, mutation dialogs, resource chrome). Avoid copy-paste implementations.

---

## Action framework

Generic resource mutations go through **`POST /api/actions`**. Handlers register verbs on the ActionRegistry; the UI discovers allowed actions via capability checks. Specialized workflows such as Pod Debug sessions and guarded Helm recovery use explicit endpoints, but must retain guarded UI review, exact authorization checks, read-only enforcement, and Kubernetes as the final authorization/admission boundary.

---

## RBAC awareness

The UI must not surface actions the cluster forbids. Use `POST /api/capabilities` for resource actions and `POST /api/auth/can-i` for targeted read/access checks; show denial reasons when useful.

---

## Activity runtime

The Activity Panel displays backend work such as container terminals, port-forwards
and Helm operations alongside browser-owned local terminals.

### Terminal lifetimes

- **Local tab:** `localTerminals.tsx` captures context and namespace at creation.
  `ActivityTabs` keeps the view mounted when hidden. Its draft, output and up to
  100 history entries live in the browser, not in the backend session manager.
  Switching tabs does not retarget a command. Closing the tab disposes the view
  and aborts outstanding completion and command requests.
- **Local command:** `LocalTerminalView` runs one command at a time per tab.
  Each submission gets a new HTTP request, not a persistent host shell or Pod
  connection. Interrupt cancels that request and leaves the tab usable. Late
  output from an interrupted request cannot update the next command.
- **Container terminal:** `internal/session` owns the session record and target.
  `internal/stream` opens exec or debug attach over the terminal WebSocket and
  updates session state when the stream ends. The record is not a resumable
  shell. Explicit session deletion calls the manager's `Stop` operation.

---

## Observability

Prefer **clear** errors, activity timeline, and runtime logs for operator visibility. Dataplane-backed list APIs expose **snapshot metadata** (`freshness`, `coverage`, `degradation`, `completeness`, `state`) so the UI can be honest about data quality.

---

## Read path: dataplane vs handler

- **Dataplane** owns scheduler-mediated **list snapshots** and **projections** built only from those snapshots (no hidden live kube calls inside projection builders).
- **Handlers** use snapshots/projections for the surfaces documented in [API_READ_OWNERSHIP.md](API_READ_OWNERSHIP.md).
- **Direct `kube` reads** in handlers are **intentional exceptions** (detail, events, YAML, relations, selected namespace helpers, Helm chart catalog, etc.). Prefer dataplane ownership for list-style reads and keep remaining exceptions obvious in `internal/server`.

Live list streams notify the UI of committed snapshot revisions; the UI still
reads rows from the snapshot. In contrast, console and Pod log streams carry
output directly. A log download is a separate bounded read, not stream replay.
See [API read ownership](API_READ_OWNERSHIP.md#57-local-console-reads) for route
owners and limits. Update that guide when changing a user-facing **GET** or
read-shaped route under `/api`.

---

## Maintainability

Favor readable code, explicit boundaries, and minimal duplication. Documentation should describe **current behavior**, not migration history.
