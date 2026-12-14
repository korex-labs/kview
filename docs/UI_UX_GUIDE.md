# UI / UX Guide

This document defines the **UI architecture contract** for kview.

The UI must remain:

- consistent
- predictable
- reusable
- operator‑friendly

---

# Navigation Model

kview uses **drawer-based navigation**.

Pattern:

List → Row → Drawer

The list remains visible while the drawer displays resource details.

---

# Keyboard And Focus

App-owned keyboard shortcuts are centralized in
`ui/src/keyboard/KeyboardProvider.tsx`. New surfaces must not add window-level
`keydown` listeners for normal app shortcuts or Escape handling.

Use the keyboard provider APIs instead:

- Register focus scopes for app surfaces that temporarily own keyboard behavior
  (drawers, settings, help, dialogs, terminals).
- Register contextual actions for current-resource shortcuts.
- Keep text inputs, selects, menus, popovers, dialogs, and terminal surfaces
  protected from global shortcut handling.
- Route Escape ownership through the active keyboard scope unless the key event
  belongs to a nested overlay.
- Add direct window listeners only for low-level browser integration cases, and
  document why the provider cannot own that behavior.

Focus restoration must be explicit and scoped. Avoid component-local focus loops
that can steal focus from dialogs, popovers, text inputs, or terminal sessions.

---

# Native Scrollbars

`theme.css` owns light/dark thumb, hover and track tokens. Opt in with
`kview-native-scrollbar` **on the existing scroll owner**, never the app root or
all Papers. Coverage starts with Dashboard's vertical Paper, ResourceTags' portaled
Menu paper, and the separate horizontal/vertical `.MuiDataGrid-scrollbar` owners
via `ResourceListPage`'s `classes.scrollbar`. This canonical component means
**all resource lists** receive the grid styling; no per-resource special case is
introduced. MUI v9's virtual scroller/ref and iOS native-scrollbar path are left
untouched; do not force its hidden desktop bars visible.

Keep native `auto` width, existing overflow axes, heights, Dashboard stable gutter,
virtualization and focus/scroll restoration. Inherited scrollbar color is reset
on non-opted-in descendants so nested panes do not silently inherit styling;
explicit nested opt-ins retain their own colors.
Standard color styling takes precedence; WebKit paint-only fallback is guarded
for engines without standard color support. Forced colors restore native colors.
No wrappers, scrolling library, smooth movement, wheel handlers or hidden bars.
OS overlay preferences still control visibility; always-visible bars and exact
cross-engine appearance are not promised. Terminal, YAML overlays, graph zoom,
log follow-tail and unrelated dialogs remain outside this scoped styling.

The main Sidebar navigation list, Settings/Help side rails and their main content
surfaces opt in individually, not through the shared sideRail token. Resource
drawers opt in their explicit ordinary Overview, details/spec, inventory/list,
Events outer and Metadata scroll owners. Additional owners include Namespace
Overview and its suppressed list, custom-resource Spec/Status outer panels and
detail-error panel, Helm chart Versions/deployment browse lists, Helm release
Recovery and Release Notes, and ordinary outer Resource Map panels (generic and
Helm). Graph internals and their wheel/zoom handling remain untouched.

Reuse the class on those existing Boxes/Stacks, whether overflow comes from
shared sx tokens or inline sx. Do not style RightDrawer/ResourceDrawerShell or
drawerBodySx: those are layout/clipping boundaries, not the panel scroll owner.
Keep direct Tabs children intact for auxiliary-tab discovery. Direct custom-
resource Events and injected Notes have no existing ordinary scrolling container;
leave their layout unchanged rather than adding wrappers or changing overflow in
a color-only pass. Nested independently scrolling code/editors/logs, textareas,
relationship evidence lists and unrelated feature surfaces remain native unless
explicitly opted in. This is not blanket coverage of every scrollbar in the app.

Before expanding scope, manually check both themes with a long Dashboard, a
large/wide resource grid and a long tag menu: thumb/track and hover contrast,
wheel, pointer drag, touch where available, keyboard focus/selection and Escape,
refresh scroll retention, and narrow-window horizontal access without page
scrolling. Include OS overlay/persistent-scrollbar and forced-color settings.
Mounted tests establish DOM/style and interaction contracts, not rendered pixels.
Keep any further rollout scoped to audited scroll owners and maintainer feedback.

---

# Resource List Pattern

All resource lists follow the same layout:

Toolbar  
DataGrid  
Footer  
Drawer

Lists must support:

- sorting
- filtering
- selection
- refresh

---

# Drawer Pattern

Drawers are the primary inspection surface.

Typical structure:

Header  
Tabs  
Content Sections

Drawers should stay compact and information‑dense.

All resource drawers must follow the signals‑first content contract defined in
**Signals‑first Drawer Content** below (canonical tab order, Overview section
order, and the `AttentionSummary` component).

---

# Signals‑first Drawer Content

Drawers are opened because a row drew the operator's attention.
Every drawer must answer questions in this order:

1. What's wrong (signals / attention reasons / unhealthy conditions / recent Warning events)
2. What is it doing now (key operational state)
3. What is it related to (pods, endpoints, subjects, keys, …)
4. What is it defined as (spec, metadata)
5. Raw (events, logs, YAML)

## Tab ordering

The ordinary native tab order is:

Overview → <kind‑specific relation tabs> → Spec? → Events → Logs? → Metadata → YAML

Pod drawers group Metadata and YAML under **Object → Details / YAML** instead.
Preserve the existing Metadata and YAML keyboard action IDs through explicit
contextual handlers. Other resource groupings remain unchanged.

The shared shell appends **Resource Map** and local operator **Notes** when
available; Metadata/YAML are therefore not necessarily the final visible tabs.
Helm has its own artifact/operation tabs: **Release Notes** is chart-rendered
content, distinct from local **Notes**, and **Recovery** remains a native lazy tab.

`ResourceDrawerShell` uses `ResourceDrawerTabs` to provide scroll controls and a
**More** destination menu when the row overflows, including narrow/mobile
widths. Keep original tabs and semantic action markers mounted, preserve source
order, and reveal the selection on resize without undoing manual scrolling.

Logs is owned by the resource that streams logs (today: Pod). Workload drawers
that do not stream their own logs must not add a Logs tab; they navigate to a
Pod drawer via their Pods relation tab, and the Pod drawer is where Logs lives.

Supported resources may expose a guarded live-patch action from the YAML tab.
That action must:

- open a dedicated edit flow rather than editing inline in-place
- keep resource identity fixed (kind / apiVersion / name / namespace)
- require server validation before apply
- require typed confirmation before the live apply step
- surface conflict and managed-resource warnings clearly

## Overview tab content order

Inside the Overview tab, sections must appear in this fixed order. Any section
with nothing to show is hidden (no empty placeholders).

1. Actions                        (Section, divider={false})
2. AttentionSummary               (health chip + attention reasons + jump chips)
3. Signals                        (per‑resource signals, severity‑sorted)
4. Conditions (unhealthy first)   (ConditionsTable with unhealthyFirst)
5. Key state                      (replicas / endpoint readiness / usage gauges)
6. Recent Warning events          (last 3, link to Events tab)
7. Compact summary KV             (name / namespace / age / phase only)

The full metadata grid (labels, annotations, full key/value summary, spec
detail) lives in Metadata / Spec or Pod Object → Details, never in Overview.

## AttentionSummary component

All drawers use the shared `AttentionSummary` component for the top‑of‑overview
state callout. It consolidates what were previously four separate patterns
(health chip, loose attention‑reason chips, `WarningsSection`, ad‑hoc signal
boxes).

`AttentionSummary` renders nothing when a resource has no attention‑worthy
state. Drawers must not reimplement this block inline.

## Signal sources

Signals are produced by the **backend** dataplane signal engine. The UI must
not compute, threshold, or aggregate warnings. If a warning needs to exist, it
is added to the dataplane signal engine first and then exposed through one of
the sources below.

In priority order:

1. Dedicated signals endpoint (namespaces today; per‑resource over time)
2. DTO fields populated by the backend: `needsAttention`, `healthBucket`,
   `attentionReasons`, structured warnings (e.g. `IngressWarningsDTO`)
3. Conditions with unhealthy status (display‑only sorting, not invented data)
4. Warning‑type events (display‑only filter, not invented data)

All sources funnel into `AttentionSummary` + the Signals section; no drawer
invents its own layout for signal display, and no drawer invents its own
warnings.

Signal acknowledgement is a local operator workflow. Dashboard and namespace
signal tables expose acknowledgement actions with optional comments; acknowledged
signals remain visible with quieter status treatment so users can distinguish
"known" from "resolved". Resource attention summaries should prefer open signals
and may show acknowledged signals only when no open signals remain.

---

# UI Tokens

UI tokens define:

- spacing
- drawer width
- typography
- colors
- table density

Tokens must be reused instead of inline styles whenever possible.

---

# Component Reuse

Common patterns must be extracted into reusable components.

Examples:

- resource table patterns
- action buttons
- mutation dialogs
- drawer shells

Avoid copy‑paste implementations.

## Tab appearance and overflow

Use `ui/src/theme/tabTokens.ts` for shared drawer/Settings appearance and
explicit overflow policies, not a new tab wrapper. Keep direct MUI `Tabs`/`Tab`
children in resource drawers: the shell discovers semantic actions and injects
Notes and Resource Map there. Appearance does not own panel mounting.

- `overflowOnlyTabsProps`: automatic arrows, including mobile; Settings keeps
  its existing disabled-arrow collapse geometry. Activity keeps its compact
  header/session density and mounted terminal content.
- `reservedSlotsTabsProps` + `reservedSlotsTabsSx`: Dashboard retains both
  non-shrinking 32px arrow slots, stable node identities and existing tab widths.
- Shared drawer/Settings tabs retain 40px minimum height, horizontal icon/text
  spacing and sentence case. Keep meaningful existing icons and visible labels;
  text-only strips do not need decorative icons.
- Dense Settings selects reuse `settings/shared/denseSelectMenuProps.ts`; keep
  MUI menu focus, sizing and checkbox behavior intact.
- Resource list filters use a shrinkable 340px flex basis bounded by their
  container, not a viewport-only minimum width.

## Syntax highlighting and text shadows

Keep syntax highlighting shadow-free in both themes. The Prism palette used by
Pod logs (Pretty JSON) adds `0 1px white` to both `pre` and `code`. This looks
like blurred text on dark backgrounds. In `SyntaxHighlight.tsx`, explicitly set
`textShadow: "none"` on both `customStyle` and `codeTagProps.style` after merging
caller styles. A reset on the viewer or search matches alone is not enough.

For Pretty JSON logs, replace Prism's `operator` style rather than merging it:
its translucent white background puts a gray box behind every colon. Keep
separators transparent in both modes and dark log tokens at least 7:1 against
`--code-bg`. Search matches may still use a deliberate highlight.

When changing highlighters, verify the loaded JSON renderer, not just its plain
fallback. Compare Pretty on/off in dark and light themes, including a search hit.
The regression test lives in `PodDrawer.logs.test.tsx`.

## Action controls

All command-style controls use the shared action primitives in
`ui/src/components/shared/AppActions.tsx`.

| Component | Use |
|---|---|
| `AppButton` | Standard visible action button |
| `AppIconButton` | Icon-only action with required tooltip and aria label |
| `DialogActionButton` | Dialog footer action with fixed cancel / primary / destructive treatment |
| `ActionButton` | Resource mutation actions that execute through the mutation dialog |

Raw MUI `Button` and `IconButton` usage is limited to the shared primitives
unless a component has a documented integration reason. New icon-only actions
must provide a tooltip and accessible label through `AppIconButton`. Dialog
footers must use `DialogActionButton` so cancel, save, warning, and destructive
actions stay visually consistent.

---

# Capability‑Aware UI

Actions must respect RBAC capabilities.

The UI queries:

POST /api/capabilities

Actions must:

- hide if unavailable
- disable if forbidden
- show denial reason when needed

---

# Settings Form Patterns

All settings UI is built from the primitives in
`ui/src/components/settings/shared/`. Do not duplicate these patterns inline.

## Primitives

| Component | Purpose |
|---|---|
| `SettingField` | Universal field wrapper for text, number, and custom controls |
| `SettingRow` | Single-line toggle (Switch) row |
| `SettingSection` | Named section container with max-width cap |
| `SettingGrid` | Responsive two / three / auto-fit column grid |
| `FieldGroup` | Indented visual group for conditional sub-fields |
| `ScopeTag` | Inline chip showing global / context override state |

## Label contract

- Text inputs, number inputs, selects: **label always above the control**,
  rendered by `SettingField` as a `<label>` element with `htmlFor`.
- Toggles: **label always beside the switch**, via `SettingRow`.
- Never place a label inside the input as placeholder-only.
- Never use the HTML `title` attribute as the hint mechanism.

## Hint contract

- Complex or non-obvious fields: pass a `hint` string to `SettingField` or
  `SettingRow`. It renders as an `InfoHint` (ⓘ icon with Tooltip) inline with
  the label.
- Do not put the hint text in `helperText`; reserve `helperText` for
  constraints, defaults, and validation errors.

## helperText contract

Only one piece of information lives in `helperText` at a time, in this priority:

1. `error` string (shown in red, replaces all other helper text)
2. `"Global: X"` — auto-injected by `SettingField` when `overrideState="inherited"`
   and `globalValue` is provided
3. Constraint or default: e.g. `"Default: 3600"`, `"Range: 1–50"`

## Units contract

Pass `unit` to `SettingField` for any field whose value has a physical unit.
The unit renders as an end-adornment inside the input; never in the label or
`helperText`.

Canonical abbreviations — use these exactly, never freeform strings:

| Unit | Abbreviation |
|---|---|
| Seconds | `s` |
| Milliseconds | `ms` |
| Minutes | `min` |
| Hours | `h` |
| Percent | `%` |

## Required fields

Pass `required` to `SettingField`. A red `*` appears in the label. Do not
indicate required status only via placeholder or helperText.

## Validation / error contract

Pass `error?: string` to `SettingField`. When set, `helperText` turns red and
shows the error. Clear it to `undefined` when the value is valid.

## Scope / inheritance contract

Only render scope UI when the parent is actively in context-editing mode.
When in context-editing mode, pass `overrideState` to every `SettingField` and
`SettingRow`:

- `"inherited"` — field is using the global value; a muted `global` chip
  appears on the right. Optionally pass `globalValue` to show the inherited
  value in `helperText`.
- `"overridden"` — field has a context-specific value; an info-colored
  `context` chip with a reset button (RestartAltIcon) appears on the right.

Section-level reset (clear all field overrides in a section at once) belongs
in the `SettingSection` `actions` slot.

Do not render scope chips in global-editing mode.

## Layout rules

- All settings content is wrapped in `SettingSection` with the default
  `maxWidth={900}`. This cap prevents inputs from stretching across very wide
  viewports.
- Spacing inside a section: `gap: 1` between fields, `gap: 2` between sections.
- Multi-column layouts use `SettingGrid variant="two"` or `"three"` for stable
  column counts. Use `"auto"` only when the field count is genuinely variable
  and a fixed column count would create ugly gaps.
- Conditional sub-fields (fields that appear only when another field has a
  specific value) are wrapped in `FieldGroup` to give them visual identity.

---

# User Settings

kview exposes a full-page Settings view from the header, next to the theme selector.

Settings are browser-local. `KviewUserSettingsV2` owns appearance, keyboard,
smart filters, resource tags, resource macros, dynamic links, saved views,
operator profiles, custom commands/actions, Pod Debug defaults, and dataplane
policy. Navigation state remains separate, but explicit transfer bundles may also
include selected operator-owned state such as favourite namespaces, signal
acknowledgements/history, and Investigation Snapshots.

Full-profile backup and selective transfer are distinct workflows. Full-profile
backup preserves the complete supported settings/app-state model. Selective
transfer exposes named sections and must validate, preview, and report conflict
handling before applying imported data. Keep this contract synchronized with
`ui/src/settings.ts` and `docs/user/import-export.md`.

Custom container commands must appear only on matching Pod containers. Safe commands require simple confirmation; dangerous commands require typed confirmation before execution. Command output should render according to the configured output type: free text, key-value, CSV/delimited table, code-highlighted text, or downloadable file.

Custom workload actions must appear only on matching patch-capable workload resources. Safe actions require simple confirmation; dangerous actions require typed confirmation before execution. The first action pack is workload-scoped and supports set/unset env, set image, and raw JSON/merge patch presets for Deployments, StatefulSets, DaemonSets, and ReplicaSets.

NS Enrichment settings must keep focused enrichment as the default: current, recent, and favourite namespaces, idle-gated and capped. Background namespace sweep is opt-in and should use warning copy because large contexts can create many Kubernetes reads over time. Backend dataplane tuning must be documented in DATAPLANE.md when behavior changes.

## Keyboard Navigation

kview uses a hybrid keyboard model:

- browser-safe global shortcuts for common actions
- GitLab-style `g` sequences for navigation
- K9s-style `:` command mode for resource, namespace, context, and settings commands
- native MUI DataGrid focus and arrow-key behavior inside resource tables
- contextual drawer/resource shortcuts only while the relevant drawer is active

Shortcuts must not run while focus is inside text inputs, selects, editors, terminals, menus, autocomplete poppers, modal dialogs, or drawer surfaces unless the shortcut is explicitly owned by that focused surface.

The runtime shortcut registry is the source of truth for the Help dialog. When a setting disables optional bindings, help content must reflect the active keymap instead of documenting unavailable keys.

Keyboard settings are part of the browser-local settings profile. Users select a
keymap preset and may override, add, disable, or reset bindings for stable typed
action IDs. Runtime dispatch, Settings, command suggestions, and shortcut Help
must consume the same compiled effective registry. Exact and prefix conflicts
must block Apply; reserved browser/OS bindings should remain visible warnings.

Dynamic Custom Command and Custom Action bindings must reuse their normal target
selection, RBAC, confirmation, and dangerous-action workflows. Keyboard dispatch
must never invoke a mutation API directly.

When a resource table filter is focused, typing must stay in the filter. Pressing Enter from the filter moves focus into the table. Closing a drawer should restore focus to the previously opened table row so keyboard table navigation can continue naturally.

`docs/KEYBOARD_FOCUS.md` is the authoritative engineering contract for presets,
scope ownership, action registration, conflict handling, Escape, and focus
restoration. `docs/user/keyboard-shortcuts.md` documents the user-facing workflow.

---

# Cross‑Resource Navigation

Navigation between related resources should be first‑class.

Examples:

Pod → Node  
Service → Pods  
Deployment → ReplicaSets

These links open new drawers.

---

# Error Handling

Errors must be:

- visible
- structured
- consistent

Prefer mutation dialogs and activity logs for error reporting.

---

# Consistency Rules

Maintain consistent:

- typography
- spacing
- drawer layouts
- action placement
- table density

---

# Gauge & Progress Components

All gauge and progress visualizations must use the shared components below. Do not
implement inline bar or progress elements.

## GaugeBar — single-value percentage bar

Use for: resource quota utilization, HPA replica counts, metric targets, CPU/memory
percentages — any single value expressed as 0-100%.

```tsx
import GaugeBar, { type GaugeTone } from "../shared/GaugeBar";

<GaugeBar value={72} tone="warning" label="72%" />
```

Props:

- `value` — number 0-100 (auto-clamped)
- `tone` — `"success" | "warning" | "error" | "info" | "primary" | "default"`
- `label` — optional React node centered over the bar
- `height` — override px height (defaults to `GAUGE_HEIGHT` token)

Tone thresholds (recommended convention): success < 80%, warning 80–89%, error ≥ 90%.

## GaugeTableRow — canonical gauge panel row

Use for every gauge panel in the application. All four gauge-bearing panels
(cluster dashboard dataplane, namespace health overview, namespace capacity quotas,
HPA scaling and metric targets) use this component exclusively.

```tsx
import GaugeTableRow from "../shared/GaugeTableRow";
import { Table, TableBody } from "@mui/material";

<Table size="small">
  <TableBody>
    <GaugeTableRow
      label="Current replicas"
      bar={<GaugeBar value={72} tone="warning" />}
      summary="72 current / 100 max"
    />
  </TableBody>
</Table>
```

Props: `label` (bold, 12 px, left), `bar` (GaugeBar or StackedMetricBar), `summary`
(12 px, secondary color, right-aligned), optional `hint` (tooltip icon after label).

Column widths are fixed inside the component (25 % label / auto bar / 26 % summary).
Do not override column widths per-callsite.

Rules:
- No text or percent labels rendered inside the bar itself.
- No chips inside the summary cell — text only.
- Label font is never monospace.
- Do not use table headers above GaugeTableRow tables; the enclosing Section title
  provides sufficient context.

## StackedMetricBar — multi-segment proportional bar

Use for: health distribution across states (running/pending/failed), hit/miss ratios,
traffic mix — any value that is a sum of categorized counts.

```tsx
import StackedMetricBar from "../shared/StackedMetricBar";

<StackedMetricBar segments={[
  { label: "Healthy",     value: 8, color: "#2e7d32" },
  { label: "Progressing", value: 1, color: "#ed6c02" },
  { label: "Degraded",    value: 1, color: "#d32f2f" },
]} />
```

Props: `segments: Array<{ label: string; value: number; color: string }>`.  
Segments with `value <= 0` are skipped. Each segment shows a tooltip with label and value.

## Tokens

Defined in `src/theme/sxTokens.ts`:

- `GAUGE_HEIGHT = 20` — standard bar height in px for both GaugeBar and StackedMetricBar
- `GAUGE_BORDER_RADIUS = 2` — slightly rounded squared corners (8 px); do not override per-callsite
- `GAUGE_TRACK_BG` — background color for the empty gauge track; used by both components

## Segment colors

Always use the named constants — never hardcode hex values:

| Token | Hex | Use |
|---|---|---|
| `GAUGE_COLOR_HEALTHY` | `#2e7d32` | Healthy, running, cache hit, nominal |
| `GAUGE_COLOR_WARNING` | `#ed6c02` | Progressing, pending, cache miss |
| `GAUGE_COLOR_ERROR` | `#d32f2f` | Failed, degraded, error |
| `GAUGE_COLOR_NEUTRAL` | `#607d8b` | Completed / succeeded (terminal-ok) |
| `GAUGE_COLOR_UNKNOWN` | `#8e24aa` | Unknown state |

---

# Related documentation

- [ARCHITECTURE.md](ARCHITECTURE.md) — product architecture and read/mutation boundaries
- [DATAPLANE.md](DATAPLANE.md) — snapshot metadata and dataplane behavior (for list honesty chips and dashboard copy)
- [API_READ_OWNERSHIP.md](API_READ_OWNERSHIP.md) — which routes are snapshot-backed vs direct read
