# Navigation

kview is organized around a left sidebar, dense resource lists, and right-side
drawers.

## What This Is For

Navigation keeps cluster scope, namespace scope, resource views, background
activity, and search reachable without leaving the current workflow.

## Cluster details

Choose **Cluster details** in the header to inspect the selected context. The configured user is a kubeconfig entry, not a verified identity. The endpoint shows only the origin. The API check reads the Kubernetes version once when opened; it does not check workload health. For exec and auth-provider configurations the check is skipped (unknown) to avoid running credential plugins.

**Download incomplete template** saves only this context, its namespace and cluster origin. Restore any API path prefix, configure trust and authentication, and verify the destination before use. This is not a working login or a backup.

## Sidebar

The sidebar contains:

- Kubernetes context selector
- Namespace selector or manual namespace input
- Resource groups: Workloads, Networking, Configuration, Access Control,
  Storage, Helm, Extensions, and Cluster
- Recent resource sections when the optional Recent menu setting is enabled

Cluster-scoped views do not use a namespace. Namespaced views use the active
namespace from the sidebar.

The selected context and namespace are saved locally and restored on the next
app start when they are still available. If the saved namespace no longer
exists in the selected context, kview falls back to the context default
namespace or `default`.

Opening the **Namespace** dropdown refreshes its inventory for the selected
context, so newly discovered namespaces appear without reloading the app.
Existing options remain usable while the request is pending or if it fails.
Refreshing the inventory does not change the selected namespace or resource
view. Discovery still follows the dataplane's cache and refresh policy.

Resource groups in the sidebar can be collapsed or expanded. kview remembers
collapsed group state locally, so the sidebar keeps the same shape after a
restart.

## Optional Behavior

The namespace selector normally sorts namespaces alphabetically. If **Smart
namespace sorting** is enabled in Settings, favourites and recently used
namespaces are promoted ahead of the remaining namespace list.

The Recent section is optional and disabled by default. When enabled, it appears
above the normal resource groups and contains recently opened resource sections.
The number of entries is controlled by **Recent menu limit**.

## Resource Lists

Resource list pages use the same pattern:

- Toolbar for search, filters, and refresh
- Dense table for resource rows
- Status metadata about freshness and partial data when available
- Row selection that opens a resource drawer

Most lists support text filtering and sorting. Some lists also expose generated
quick filters from the dataplane.

Generated quick filters depend on the optional **Smart Filters** setting. When
Smart Filters are enabled, kview evaluates configured rules against list rows
and shows a chip only when enough rows match the generated label. When Smart
Filters are disabled, the text filter still works and generated chips are
hidden.

Resource tag columns depend on the optional **Resource Tags** setting. When tags
are disabled, list columns and drawer tag controls are hidden. When tags are
enabled, supported lists include a **Tags** column and `tag:<name>` text
filtering can match assigned or inherited tags.

## Drawers

Drawers keep the list visible while showing resource details. The Overview tab
focuses on operational state first: actions, attention signals, unhealthy
conditions, current state, and recent warnings.

Resource drawers also add **Notes** to the same tab strip as Overview, Events,
Metadata, and YAML. When a resource already has saved notes, the resource list
shows a **Notes** triage chip on that row and the Notes tab shows the same
triage state. This tab stores local operator knowledge about the selected
object. Use **Triage state** to record how operators should treat the object:
**Watch item**, **Known behavior**, **Do not touch**, **Investigating**, or
**Resolved**. Use **Operator note** for the short context or decision, and
**Reference link** for an optional runbook, ticket, dashboard, or docs URL.
Notes are keyed by context, resource kind, namespace, and name; they stay local
to the browser and are not written back to Kubernetes annotations.

The trailing tabs usually contain Events, Metadata, and YAML. In Pod drawers,
**Object** groups metadata under **Details** and the existing **YAML** view.
Supported resources may expose guarded YAML editing from the YAML view.

When the tab row does not fit, use the scroll arrows or **More** to select a
section directly. Menu entries reuse their tab icons. The menu follows the available drawer width, including
**Resource Map** and **Notes**. Resizing does not change the selected section.
Existing configured tab shortcuts also work when a tab is outside the visible
part of the row. In Pod drawers, the Metadata and YAML shortcuts open the
corresponding view inside **Object**.

Resource drawers can be resized by dragging the left edge. The width is saved
locally and reused for later drawers. Use **Expand drawer to full screen** for
more space and **Restore drawer size** to return to the saved width.

## Activity Panel

The Activity Panel is the bottom panel that tracks background work and live
runtime sessions. It stays aligned with the main content area and can be
collapsed, expanded, or resized vertically.

The panel tabs are:

- **Activities**: recent and active runtime operations such as terminal
  sessions, port forwards, dataplane snapshots, namespace enrichment, runtime
  logs, and connectivity events. Saved investigation snapshots stay in resource
  **Notes** and header search; their **Investigating** triage state is not running
  work and does not appear in Activities.
- **Work**: current dataplane scheduler work, including running and queued
  snapshot tasks, cluster, kind, namespace, priority, source, wait time, and
  running time.
- **Terminals**: open terminal sessions started from supported resource actions.
  Multiple terminals can be open at once and are shown as tabs inside the
  panel.
- **Port forwards**: active port-forward sessions with local endpoint, remote
  port, target service or pod, and actions to open or stop the forward.
- **Logs**: kview runtime log entries.

The Activity Panel header also shows backend and cluster status dots. Hover the
status area to see the current backend, cluster, and context details.

Double-click the panel header or use the expand/collapse button to toggle the
panel. Drag the top edge of the open panel to resize it. kview remembers the
open or collapsed state and the last selected height locally.

Keyboard shortcuts can also control the panel: <kbd>Alt+A</kbd> toggles it,
<kbd>Alt+1</kbd> through <kbd>Alt+5</kbd> open the Activities, Work,
Terminals, Port forwards, and Logs tabs, and <kbd>g a</kbd> / <kbd>g 1</kbd>
through <kbd>g 5</kbd> provide command-style alternatives.

## Search And Commands

Use the header **Search or command** input to find resources from cached
dataplane snapshots, saved investigation snapshots, or jump to resource views,
namespaces, contexts, and settings. Cached resource results can match by name,
namespace, kind, or cached health/signal context. Saved investigation results
match local snapshot titles, triage state, signal/resource identity, related
signal types, and operator notes; selecting one opens its primary resource.
Result rows show kind and match-reason chips, namespace scope, and any cached
health, status, or signal chips so failing resources stand out before you open
the drawer. Press <kbd>Ctrl+K</kbd> to focus it. Type <kbd>:</kbd> to show
command suggestions.

### Cached Resource Filters

Combine plain text with filters, for example `kind:pod ns:prod signal:high`.
Every term must match; keys and values are case-insensitive.

- `kind:pod`: exact resource kind; singular/plural names and `pvc`, `pv`, `hpa`,
  and `crd` aliases are supported.
- `ns:prod` or `namespace:prod`: exact namespace.
- `context:my-cluster` or `cluster:my-cluster`: narrows the active-context
  results; it does not switch context or search another cluster.
- `name:api`: resource-name substring.
- `health:problem`, `status:Running`, `signal:high`: exact cached field values.
  Use double quotes for spaces, such as `status:"Not Ready"`.
- `attention:true` or `attention:false`: the cached attention flag, not proof
  of cluster-wide health or complete signal coverage.

Recognized filters become removable chips inside the input after a space or
leaving the field. The text is replaced, not duplicated; the header keeps its
height. While typing the final token, it stays editable (for example extending
`kind:pod` to `kind:pods`). Unknown keys, invalid values and
unfinished filters remain literal search text. Escapes, OR and negation are not
supported. Queries over 4,096 UTF-8 bytes or 64 terms are treated as literal text.
These filters apply to cached resource results, not saved investigation notes
or command suggestions. Search does not scan Kubernetes or warm unloaded data.

In a namespaced view, search requests the current namespace separately and
shows those results first without waiting for the rest of the active context.
Other namespaces and cluster-scoped results follow. An explicit `ns:` or
`namespace:` filter overrides this preference. **Load more cached resources**
continues the namespace page before the remaining context. If a request fails,
the popup keeps successful results and shows the error. **Retry failed search**
retries failed pages separately; **Load more cached resources** continues the
successful partition even if the other one keeps failing.

### Open A Focused Map

Select the **Map** entry immediately after a supported resource in the search
dropdown to open its **Resource Map** directly. Keyboard users can select that
entry with the arrow keys and press <kbd>Enter</kbd>.
Ordinary result selection and <kbd>Enter</kbd> keep opening resource details.
The map uses the result's exact context, namespace and resource identity; changing
the app context closes this map. It shows bounded cached relationships, not a
complete impact assessment. Missing or partial evidence remains visible.
Virtual or unsupported identities, including Helm search results, do not expose
this shortcut. Opening a related resource from the map uses nested drawers.

Use <kbd>/</kbd> to focus the current table filter. Table filters narrow the
visible list and are separate from cached dataplane search.

Press <kbd>?</kbd> in the app to show keyboard shortcuts. Some shortcuts are
optional: Settings can disable single-letter global search (<kbd>s</kbd>) and
the extra <kbd>h/j/k/l</kbd> or <kbd>a/s/d/f</kbd> table navigation bindings.
Arrow-key table navigation and <kbd>Ctrl+K</kbd> header search access remain
available.

## Related Settings

- **Smart namespace sorting**
- **Recent menu**
- **Recent menu limit**
- **Smart Filters**
- **Resource Tags**
- **Keyboard**
