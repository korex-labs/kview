# Activity Panel

The Activity Panel is the fixed bottom panel for background work, runtime
sessions, port forwards, and kview runtime logs.

## What This Is For

Use the Activity Panel to monitor work that continues after the original action
starts, such as dataplane snapshots, namespace enrichment, terminal sessions,
and port forwards.

## Main Controls

- **Collapse / expand**: use the chevron button or double-click the panel
  header.
- **Maximize activity panel**: use the fullscreen button beside the chevron to
  fill the app window without leaving the current view. You can switch sections
  and terminal tabs without reconnecting or losing typed input. Choose **Restore
  activity panel** to return to the previous height with the current tab selected.
  Escape also restores the panel when focus is on a panel control; terminal input,
  menus, and dialogs keep their own Escape behavior. Collapsing the panel exits
  fullscreen, including when you close the last terminal from the Terminals tab.
- **Resize**: drag the top edge of the open panel.
- **Status area**: shows backend and cluster status dots plus active context
  details on hover.
- **Tabs**: switch between **Activities**, **Work**, **Terminals**,
  **Port forwards**, and **Logs**. When space is limited, the strip scrolls with
  overflow arrows, including on mobile. Terminal session tabs scroll the same way.

## Tabs

**Activities** shows recent and active runtime operations. Rows include type,
resource, target, status, duration, and actions for terminal, port-forward, and
log-related entries.

**Work** shows dataplane scheduler state. It separates running and queued work
and includes cluster, kind, namespace, priority, source, queued time, running
time, and work key.

**Terminals** shows open terminal sessions. Multiple terminal sessions can be
open at once and are represented as tabs inside the Activity Panel. **Container shell**
and **Port forward** use the context of the Pod drawer. If the Pod details do not
match that context, reopen the Pod before starting a session. Pod Debug
sessions use the same terminal surface. Explicitly closing a connected Pod Debug
terminal first sends `exit` to its shell; an ordinary connection loss does not
guarantee that the ephemeral container has terminated.

Choose **New Terminal** from the header terminal menu for a local read-only `kubectl` (alias `k`) session. It keeps its original context and namespace when you switch the main view. Use `-n` to override the namespace for one command. Up/Down recalls commands from this session; Ctrl+C interrupts its current command. The timestamp in the prompt marks completion; only `$` changes color with the result.

Use `k get` (or `k list`) to read resources, `k describe TYPE/NAME` to inspect one object, and `k logs POD -c CONTAINER -f` to follow one container. `k events`, `k api-resources`, `k api-versions`, and `k version` are also available. Press Tab after `k get ` for types advertised by the session's cluster, including custom resources. Discovery lists types, not object names or access grants; Kubernetes still checks permissions when you run a command. Other inspection commands include `explain RESOURCE.FIELD` (OpenAPI v3), `top pod` and `top node` (when metrics are available), and `cluster-info`. Use `rollout history` or `rollout status` for a named workload. `wait` observes a named resource for creation, deletion, or a condition; waits are bounded and can be interrupted with Ctrl+C. This is not a host shell or a complete kubectl CLI: mutation, arbitrary API paths and proxy access are not supported.

A command can contain up to 8,192 UTF-8 bytes. If a paste or completion would exceed that limit, kview rejects the edit and keeps the existing draft and cursor position.

Press Tab at an object name (`k get pods ` or `k logs deployment/`) to suggest names from the first 100 metadata records in the tab’s context and namespace. A supported `-n NAMESPACE` override changes that lookup; all-namespace and cluster-scoped lookups do not suggest names. For filtered lists, try `k get pods -l app=web --field-selector=status.phase=Running`; Kubernetes applies both selectors. `k logs deployment/web -f` reports the pod it follows. It selects only pods controlled by the deployment’s ReplicaSets, preferring non-terminating, running, ready pods and breaking ties by name. Ctrl+C stops that tab’s stream without affecting another tab.

The same local terminal supports `helm list`, `helm status NAME`, `helm history NAME`, and `helm get values NAME` through the embedded Helm v4 SDK. Use `h` as shorthand for `helm`. These commands read Helm release Secrets only in the session namespace. Status reports stored release metadata, not current workload health; values are user-supplied values, not computed defaults. Output defaults to JSON; use `-o yaml` for YAML. No Helm binary is needed.

Each command accepts up to 8 MiB for the Kubernetes Secret list response and 32 MiB for all decoded release revisions combined. If the list is incomplete, a release cannot be decoded, or either limit is exceeded, the command fails instead of showing partial results. If `helm list` is too large, try `helm status NAME` for one release.

**Local terminal formatting**

- `k describe pod/NAME` prints a summary, YAML resource fields, and optionally plain-text Events. The terminal highlights the resource fields. **View YAML** opens just those fields; **Copy** excludes the summary, Events, and viewer line numbers. This is not a full pod manifest. For the complete object, use `k get pod/NAME -o yaml`.
- For successful YAML output, **View YAML** retains the original layout and offers folding and line numbers. The viewer is limited to 65,536 characters of output and 512 lines of YAML; larger reports remain highlighted in the terminal without a viewer snapshot. `describe` does not accept `-o`; its resource fields are highlighted automatically.
- JSON keys, strings, numbers, and literals are colored, including on large `k get ns -o json` lists. Small results are indented for readability. Above 131,072 input characters, or when indentation and coloring would exceed the formatting budget, the terminal colors the original layout instead. Numbers are not rounded and duplicate keys are not removed.
- Logs, watches and diagnostics remain plain. Interrupting a command keeps the output already received; it does not open a partial YAML viewer.

**Port forwards** shows active port-forward sessions with local endpoint,
remote port, service, pod, and actions to open or stop the forward.
Leave **Local port** empty to try the remote port number first, then a free port.
If a port you entered is in use, enter another number or select **Use a free port**
to retry. The existing listener is left running.

**Logs** shows kview runtime log entries. It auto-scrolls while the user is at
the bottom of the log table.

## Optional Behavior

kview remembers whether the Activity Panel is open or collapsed from direct
interaction. kview also remembers the last resized panel height. This is local
UI state, not an Appearance form setting.

The panel is covered by full-surface views such as Settings and Help so it does
not overlap those screens.

## Keyboard Shortcuts

- <kbd>Alt+A</kbd> or <kbd>g a</kbd>: toggle the panel
- <kbd>Alt+1</kbd> or <kbd>g 1</kbd>: open **Activities**
- <kbd>Alt+2</kbd> or <kbd>g 2</kbd>: open **Work**
- <kbd>Alt+3</kbd> or <kbd>g 3</kbd>: open **Terminals**
- <kbd>Alt+4</kbd> or <kbd>g 4</kbd>: open **Port forwards**
- <kbd>Alt+5</kbd> or <kbd>g 5</kbd>: open **Logs**

## Permission And Data Notes

The panel reflects runtime state from the local kview backend. Terminal and
port-forward rows appear only when those sessions exist and are allowed by the
selected resource and RBAC permissions.

## Related Settings

- **Dataplane**
- **Keyboard**
