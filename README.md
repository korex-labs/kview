# kview

[![CI](https://github.com/korex-labs/kview/actions/workflows/ci.yml/badge.svg)](https://github.com/korex-labs/kview/actions/workflows/ci.yml)
[![Release](https://github.com/korex-labs/kview/actions/workflows/release.yml/badge.svg)](https://github.com/korex-labs/kview/actions/workflows/release.yml)
[![Latest release](https://img.shields.io/github/v/release/korex-labs/kview?sort=semver)](https://github.com/korex-labs/kview/releases/latest)
[![Go Reference](https://pkg.go.dev/badge/github.com/korex-labs/kview/v5.svg)](https://pkg.go.dev/github.com/korex-labs/kview/v5)
[![Go version](https://img.shields.io/github/go-mod/go-version/korex-labs/kview)](go.mod)
[![License](https://img.shields.io/github/license/korex-labs/kview)](LICENSE)

kview is a **local, single-binary Kubernetes UI** for fast, view-first cluster exploration. It runs entirely on your machine — no cloud service, no agent installation, no cluster-side components required.

---

[Install and run](#getting-started) · [Operator guide](docs/user/index.md) · [Contributing](CONTRIBUTING.md) · [Architecture and contracts](#documentation)

## Screenshots

| Cluster dashboard | Namespace signals | Pods list |
|-------------------|-------------------|-----------|
| [![Cluster dashboard](docs/screenshots/cluster-dashboard.png)](docs/screenshots/cluster-dashboard.png) | [![Namespace signals](docs/screenshots/namespace-detail-signals.png)](docs/screenshots/namespace-detail-signals.png) | [![Pods list](docs/screenshots/pods-list.png)](docs/screenshots/pods-list.png) |

More selected screenshots are available in [docs/screenshots](docs/screenshots/).

---

## Why kview

- **Single binary, zero install.** Drop the binary on your machine and point it at your kubeconfig. Embed auth plugins on `PATH` if your contexts use them; nothing else is needed.
- **Honest, truthful read metadata.** Dataplane-backed list responses carry `freshness`, `coverage`, `degradation`, `completeness`, and coarse `state` so you know exactly what you are looking at, not just a stale table with no indication of when it was last read.
- **Deep cross-resource navigation.** Drawer-based inspection with nested drawers, cross-resource links, and related-resource panels let you follow a signal from a dashboard alert through to a pod log or config map without leaving the UI.
- **RBAC-aware throughout.** Capability checks gate every action button and gracefully degrade list and detail views when permissions are limited. Derived projections such as node workload rollups from cached pod snapshots remain useful even when direct node reads are denied.
- **Predictable operator workflows.** The cluster dashboard, namespace summaries, and signals panels are designed for triage. Signals carry stable identity, advisory text, and filter keys so you can drill from a cluster-wide view into a specific namespace and then into the exact resource.
- **Smart background reads.** A scheduler-mediated dataplane handles list snapshot TTLs, deduplication, priority queuing, and partial/degraded responses. The UI refreshes in the background; you do not need to manually poll.
- **Custom commands and actions.** Define container command presets (run on matching pod containers) and workload action presets (set/unset env, set image, raw JSON patch) from the Settings view without touching the binary.

---

## Getting Started

### Binary releases

Pre-built binaries for Linux, macOS, and Windows are published on the [GitHub Releases](https://github.com/korex-labs/kview/releases) page for every `v*` tag.

Each release includes browser/server-mode binaries for all supported platforms and
additional desktop webview packages for Linux amd64 and macOS Intel/Apple Silicon.
The Windows executable carries the kview application icon for Explorer and desktop
shortcuts. The Linux desktop bundle installs an application-menu launcher and icon,
and the macOS app bundle provides Finder and Dock integration. Webview builds still
accept `--mode browser` or `--mode server`.

Download the binary for your platform, make it executable, and run:

```bash
kview
```

This starts the local server and opens the UI in your default browser.

To print the kview version and exit:

```bash
kview --version
```

To point kview at a specific kubeconfig file or directory:

```bash
kview --config ~/.kube/my-config
```

`--config` overrides `KUBECONFIG`. If neither is set, kview uses the default `~/.kube/config`.

kview uses `client-go` authentication from the selected kubeconfig. If a context uses an `exec` auth plugin, the referenced command (e.g. `kubectl`, `kubelogin`, a cloud-provider CLI) must be installed and available on `PATH` where kview runs.

On Windows, running kview from WSL is the simpler path because kubeconfig paths, shell behavior, and auth helper commands tend to match the Linux-native Kubernetes tooling setup more closely.

### Install with Go

If you have Go installed, you can install kview directly from the module:

```bash
go install github.com/korex-labs/kview/v5/cmd/kview@latest
```

This places the `kview` binary in your Go install bin directory, usually `$(go env GOPATH)/bin` or `$(go env GOBIN)` if set. Make sure that directory is on your `PATH`, then run:

```bash
kview
```

The default Go install path builds browser/server modes. Desktop webview mode requires the `webview` build tag; see [Desktop webview mode](#desktop-webview-mode).

The `/v5` path is required by Go's semantic import versioning. Using the unsuffixed module path can make Go ignore current `v5` tags and fall back to an older `v1` tag.

When installed this way, kview reports the version resolved by Go module metadata. Release binaries built by the project workflow still use the explicit release tag injected at build time.

To enable the local release-tag guard, run:

```bash
make install-git-hooks
```

To create a guarded release tag, run:

```bash
make release-tag TAG=v5.5.0
```

Release notes live in [CHANGELOG.md](CHANGELOG.md). `make release-tag` validates the Go module path, asks Codex to summarize commits from the latest release tag into the changelog, updates curated `docs/user/whats-new.md` highlights and commits both documentation files, validates again, and only then creates the annotated tag. The target requires a clean worktree before it starts so the changelog commit does not include unrelated local edits.

The release-note helper uses Codex's configured/default model. To select another model supported by your account/provider, set `CODEX_MODEL` (for example, `CODEX_MODEL=<supported-model> make release-tag TAG=vX.Y.Z`). An unset or empty override leaves model selection to Codex. If the provider rejects the selected model, choose an available model in Codex or supply the override; the helper stops before committing notes or creating the tag. Run `python3 scripts/test-release-notes.py` to check model forwarding and failure handling without calling Codex or tagging this repository.

If Codex reports `failed to refresh available models: request timed out`, check the command's final status and inspect `git status`, HEAD and the target tag before taking any action. The catalog diagnostic alone does not mean generation failed. Do not retry a release that already completed.

For a planned release on Codex CLI 0.172.0, you can bypass remote catalog discovery for just the notes invocation (requires Python 3). Export the installed binary's bundled catalog to a private temporary file, outside the checkout:

```sh
(
  catalog=$(mktemp) || exit 1
  trap 'rm -f "$catalog"' EXIT
  codex debug models --bundled > "$catalog" &&
    CODEX_MODEL_CATALOG="$catalog" make release-tag TAG=vX.Y.Z
)
```

Use the same Codex binary for export and generation. An unset or empty `CODEX_MODEL_CATALOG` preserves normal discovery. A static catalog can differ from your account's live defaults and available models; it grants no access and generation still needs a working provider connection. Only use a trusted catalog.

To prepare and commit release notes without tagging yet:

```bash
make release-notes TAG=v5.5.0
```

Git does not provide a native pre-tag hook, so the helper validates before creating the tag. The installed pre-push hook also blocks pushing manually created tags such as `v6.0.0` unless `go.mod` declares the matching `/v6` module path and prints the migration steps to fix it.

### Desktop webview mode

Every tagged release publishes these webview-enabled desktop assets:

```text
kview-<version>-linux-amd64-webview
kview-<version>-linux-amd64-desktop.tar.gz
kview-<version>-darwin-amd64-webview
kview-<version>-darwin-arm64-webview
kview-<version>-darwin-amd64-app.zip
kview-<version>-darwin-arm64-app.zip
```

For Linux desktop integration, extract the `desktop.tar.gz` bundle and run its
`./install.sh`. It installs only for the current user under `~/.local` and adds a
kview launcher/icon to the desktop application menu. The bundled binary can also
be run directly. Linux requires GTK 3 and WebKitGTK 4.1 runtime libraries; on
Debian/Ubuntu the relevant packages are `libgtk-3-0` and
`libwebkit2gtk-4.1-0`.

On macOS, extract the architecture-matching `app.zip` and launch `kview.app` for a
normal Finder/Dock application icon. The raw webview binaries remain available for
shell use. macOS uses the system WebKit framework and does not need a separate
WebKit installation. The app and raw binaries are ad-hoc signed but not
Apple-notarized. Depending on Gatekeeper policy, the first launch may require
approval in **System Settings → Privacy & Security**. Webview assets for Linux
arm64 and Windows are not published yet; those platforms continue to use the
browser/server release binary or a local webview build. A Finder-launched app
inherits the macOS GUI environment; if a kubeconfig exec plugin is not on that
`PATH`, run the raw webview binary from a shell or configure the plugin with an
absolute command path.

To build kview with Linux webview support through the pinned Docker toolchain:

```bash
make build-webview
```

Then run:

```bash
./kview
```

Webview-enabled builds use webview as the default launch mode. You can also request it explicitly:

```bash
./kview --mode webview
```

This runs the same embedded HTTP server and UI inside a native desktop webview window instead of opening a browser tab.

### Build from source

```bash
make build
```

This produces a regular browser/server-mode binary through the pinned Docker toolchain. To include Linux desktop webview support, use:

```bash
make build-webview
```

Release-style artifacts:

```bash
make build-release GOOS=linux GOARCH=amd64 OUTPUT=dist/kview-linux-amd64
make build-webview-release GOOS=linux GOARCH=amd64 OUTPUT=dist/kview-linux-amd64-webview
# Run natively on the matching macOS architecture:
make local-build-webview-release GOOS=darwin GOARCH=arm64 OUTPUT=dist/kview-darwin-arm64-webview
```

Application assets are generated from `packaging/icons/kview.svg`. Maintainers
with ImageMagick available can regenerate the PNG, ICO, and Windows PE resource
through the pinned toolchain with `make generate-app-icons`.

Webview release targets require a native CGO toolchain for the target operating
system and architecture. GitHub-hosted Linux and macOS runners build the release
assets natively. The regular release target remains CGO-free and
cross-compilable.

`make`, `make check`, `make audit`, `make build`, `make build-webview`,
`make build-release`, and `make build-webview-release` all run through the pinned Docker toolchain by
default and keep Go/npm build caches under `.cache/`, so local rebuilds reuse
dependency artifacts without requiring a host Go or Node.js installation.

Run `make audit` before pushing dependency or workflow changes. It verifies Go
modules, runs pinned `govulncheck` with the documented residual-risk allowlist,
checks npm advisories, and validates GitHub Actions workflows with pinned
`actionlint`. The same target runs in CI.

`make build`, `make build-webview`, `make build-release`, and
`make build-webview-release` build a fresh frontend bundle for the binary, but
they restore the tracked `internal/server/ui_dist` files afterward so build
verification does not leave generated asset churn in the worktree. Run
`make ui` when you intentionally want to refresh the embedded UI assets that are
checked into the repository.

Use `make build` for a current application. Direct `go build` embeds whatever
is already in `internal/server/ui_dist`; it does not refresh the frontend and
is not a supported way to obtain a current UI. The Make build targets and
`make ui` check the tracked completion catalog against Go metadata and look
for the console request and Pod action in freshly emitted JavaScript. These
are smoke checks, not browser tests. If command metadata changes, run
`go generate ./internal/console` in the pinned container and commit the
updated `localCommandCatalog.generated.json` with the source change.

The `local-*` Makefile targets are implementation details for the Docker container or explicit maintainer debugging. AI coding agents must not call host `go`, `npm`, `node`, or `local-*` targets unless the project owner explicitly asks for a host-toolchain exception.

The UI uses TypeScript 7's native compiler for `npm run typecheck`. TypeScript 6
remains installed side-by-side because `typescript-eslint` still depends on its
programmatic API; `npm run typecheck:legacy` is available for temporary diagnostic
parity checks during the TypeScript 7.0 transition.

### Verification tiers and resource limits

`make check` is the everyday baseline: clean npm install, TypeScript, ESLint,
UI logic tests (`*.test.ts`), and Go vet/tests for eight contract/logic packages:
`buildinfo`, `cluster`, `investigation`, `runtime`, `session`, `viewmeta`,
`kube/dto`, and `kube/resource/relationships`. This is a basic regression set,
not complete backend coverage; check changed Go packages separately.
`make check-full` restores all Go packages (including dataplane/server).
Mounted component scenarios
(`*.test.tsx`) remain available through `make check-full` or a targeted
`npm run test:full -- <file>` inside the pinned container. No tests are deleted.

`make check-full` and `make coverage` are explicit diagnostics, not the default
local/PR loop. PR/push CI runs the basic check, Go lint and security audit; full
non-browser checks and coverage require manual CI dispatch with `extended=true`.
Chrome/Playwright E2E are reserved for specific troubleshooting; normal browser
acceptance is manual. Neither basic nor full checks launch a browser.

Make-driven containers default to `DOCKER_CPUS=2`, `DOCKER_MEMORY=4g`,
`GOMAXPROCS=2`, `GO_PARALLELISM=2` and one Vitest worker. Make targets are
serialized even with `-j`. Limits can be explicitly overridden when needed.
Bare `make` runs the basic check and build; `make audit` remains explicit.
Installs prefer the npm cache and disable the implicit install-time audit/funding
request (`--prefer-offline --no-audit --no-fund`); the dedicated audit still runs
in CI and for dependency/security changes.
Use `DOCKER_BUILD=0` to reuse the already-built toolchain.

### Go linting

Run Go lint checks through the pinned Docker toolchain:

```bash
make lint-go
```

This runs `golangci-lint` with a practical baseline (`govet`, `staticcheck`, `errcheck`, `unused`, `ineffassign`, and `gofmt` checks).

---

## Features

### Resource exploration

- Dense resource tables with filtering and sorting across all standard Kubernetes resource kinds
- Drawer-based detail inspection with YAML, events, related resources, and status-focused summaries
- Guarded inline YAML editing on supported resources with validation, typed confirmation, and conflict-aware live apply
- Nested drawers and cross-resource navigation
- Capability-aware action buttons: delete, restart, scale, RBAC operations, Helm operations, and custom workload patches

### Cluster dashboard and signals

- Cluster-wide summary with namespace and node snapshot blocks, resource totals, and attention signals
- Signals cover elevated pod restarts, pod image pull failures, CrashLoopBackOff
  waiting states, unschedulable pods, unavailable Deployments, stale Helm
  releases, abnormal jobs, quota pressure, empty ConfigMaps/Secrets, and
  low-confidence potentially unused PVCs and service accounts
- Each signal carries stable identity, severity, advisory text (`likelyCause`, `suggestedAction`), and backend-provided quick-filter keys
- Derived node workload rollups and Helm chart catalog rows from cached snapshots when direct reads are limited

### Namespace summaries and insights

- Projection-backed namespace summaries with workload health rollups, RBAC counts, Helm release list, and coverage metadata
- Namespace insights surface the exact signals for each ResourceQuota, PVC, Service, or Helm release by resource identity
- Partial/degraded payloads returned instead of hard-failing when only part of the namespace is visible

### Read-side dataplane

- Per-context snapshot stores with scheduler-mediated TTLs, deduplication, priority queuing, and bounded concurrency
- Namespace and node observers, idle-gated enrichment, and background sweep option for large clusters
- Optional local snapshot persistence in a bbolt file for stale fallback and quick-access search (`GET /api/dataplane/search`)
- Dataplane-backed list responses include `freshness`, `coverage`, `degradation`, `completeness`, and `state` metadata

### Mutations

```text
POST /api/actions
```

Supported families: delete, restart, scale, selected workload and RBAC operations, Helm install/upgrade/uninstall. Handlers are registered in the backend `ActionRegistry`; the UI checks RBAC capabilities before surfacing each button.

### Activity panel

- Terminal, Pod Debug, port-forward, and runtime/system sessions
- Namespace row enrichment progress and long-running dataplane snapshot activity

### Local operator workflow

- Configurable keyboard presets and per-action bindings shared by runtime dispatch,
  Settings, command suggestions, and in-app Help
- Local Resource Notes, saved Investigation Snapshots, and bounded Signal Memory
  without writing operator knowledge to Kubernetes resources
- Reversible per-signal exclusion rules for reducing known noise by resource name,
  namespace, label, or annotation
- Kubernetes-native Pod Debug sessions using guarded ephemeral-container creation
  and the existing terminal Activity surface

### User settings

Browser-local settings profile (stored in `localStorage`, importable/exportable as JSON) controls:

- Dashboard refresh and initial Activity Panel state
- Smart-filter chip generation and scoped filter rules
- Custom container command presets and custom workload action presets
- Keyboard presets and per-action bindings, Pod Debug defaults, Resource Tags,
  Dynamic Links, Saved Views, and Operator Profiles
- Dataplane policy: snapshot TTLs, enrichment caps, observer intervals, scheduler budget, dashboard signal thresholds

---

## Architecture

### Backend

Written in Go:

- `client-go` Kubernetes integration
- REST API via `chi`, embedded UI via `go:embed`
- Generic mutation endpoint: `POST /api/actions` with central `ActionRegistry`
- RBAC capability checks: `POST /api/capabilities` and `POST /api/auth/can-i`
- Read-side dataplane: snapshots, scheduler, observers, projections
- Runtime activity system, terminal sessions, port-forward sessions, short-lived container exec

### Frontend

Built with React, Vite, TypeScript, and MUI. Uses shared resource list and drawer patterns, capability-aware actions, typed API responses, and reusable design tokens.

---

## Documentation

- **Local integrations:** [OpenAPI pilot](docs/LOCAL_API.md) and [opt-in read-only Signals MCP](docs/MCP.md).

- **Operators:** Use the [operator guide](docs/user/index.md) for navigation, resource inspection and safe actions. These pages are also available in the app’s Help. See the [changelog](CHANGELOG.md) for release history.
- **Contributors:** Read [Contributing](CONTRIBUTING.md) for prerequisites, workflow and review gates. Follow the [Help authoring contract](docs/user/CONTRACT.md) when changing operator documentation. AI agents start with [AGENTS.md](AGENTS.md).
- **Architecture:** Start with the [system overview](docs/ARCHITECTURE.md). For read paths, see the [dataplane](docs/DATAPLANE.md) and the separate [route ownership map](docs/API_READ_OWNERSHIP.md). For interface changes, see the [UI guide](docs/UI_UX_GUIDE.md), [view descriptors](docs/VIEW_DESCRIPTOR_CONTRACT.md) and [keyboard and focus rules](docs/KEYBOARD_FOCUS.md).
