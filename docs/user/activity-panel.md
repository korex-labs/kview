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

**Local API console**

Choose **Local terminals** → **New Terminal** in the header to use both `kubectl` (`k`) and Helm (`h`) in one read-only session. It keeps its original context and namespace when you switch the main view. For `kubectl`, use `-n` to override the namespace for one command. Helm stays in the session namespace. Up/Down recalls commands from this session; Ctrl+C interrupts its current command. The timestamp in the prompt marks completion; only `$` changes color with the result.

Use `k get` (or `k list`) to read resources, `k describe TYPE/NAME` to inspect one object, and `k logs POD -c CONTAINER -f` to follow one container. `k events`, `k api-resources`, `k api-versions`, and `k version` are also available. Turn off **Suggest names** in a terminal tab to skip object-name lookups on Tab, for example when list access is restricted. This leaves command, flag and resource-type completion available. New tabs start with name suggestions enabled. Press Tab after `k get ` for types advertised by the session's cluster, including custom resources. Discovery lists types, not object names or access grants; Kubernetes still checks permissions when you run a command. Other inspection commands include `explain RESOURCE.FIELD` (OpenAPI v3), `top pod` and `top node` (when metrics are available), and `cluster-info`. Use `rollout history` or `rollout status` for a named workload. `wait` observes a named resource for creation, deletion, or a condition; waits are bounded and can be interrupted with Ctrl+C. This is not a host shell or a complete kubectl CLI: mutation, arbitrary API paths and proxy access are not supported.

A command can contain up to 8,192 UTF-8 bytes. If a paste or completion would exceed that limit, kview rejects the edit and keeps the existing draft and cursor position.

Press Tab at an object name (`k get pods ` or `k logs deployment/`) to suggest names from the first 100 metadata records in the tab’s context and namespace. A supported `-n NAMESPACE` override changes that lookup; all-namespace and cluster-scoped lookups do not suggest names. For filtered lists, try `k get pods -l app=web --field-selector=status.phase=Running`; Kubernetes applies both selectors. `k logs deployment/web -f` reports the pod it follows. It selects only pods controlled by the deployment’s ReplicaSets, preferring non-terminating, running, ready pods and breaking ties by name. Ctrl+C stops that tab’s stream without affecting another tab.

For Pods, `k describe pod/web` includes a derived `Diagnostics` section (container state, readiness, restarts and last termination). It is not part of the Kubernetes manifest. Use `k get pod/web -o yaml` for resource YAML. Try `k get pods --show-kind --show-labels -L app,team` or `k get pod/web --ignore-not-found` (does not suppress forbidden errors). `k logs deployment/web -c main --prefix` identifies the selected source. It does not merge all replicas.

Use `k rollout history deploy/web --revision=2 -o yaml` for a deployment revision. `k wait pods/web --for=jsonpath={.status.phase}=Running --timeout=30s` supports a single simple field path, not general JSONPath. `k explain orchids.status --api-version=garden.example/v2` selects a served schema version when available.

The embedded Helm v4 client (`helm` or `h`) reads release Secrets in the session namespace only. No Helm binary is needed. Use `h help` for the supported commands and flags. With **Suggest names** enabled, press Tab at the release argument (for example `h status sh`) to complete names in the terminal namespace. This samples up to 100 Helm Secret metadata records, not values or manifests. Older revisions share the limit. If listing is denied or a name is missing, type it manually. Stored status is not live workload health. Structured output defaults to JSON; use `-o yaml` for YAML.

- `h list --failed --filter ^web --max 10` filters the latest stored revisions. Use `--offset`, `--reverse` or `--short` to page, reverse or show names only.
- `h history web --max 5` shows recent revisions. `h status web --revision 2` inspects one revision.
- `h get values web --revision 2` shows supplied values, not computed defaults. `h get manifest web` and `h get hooks web` highlight YAML automatically, without `-o`. `h get notes web` displays plain text. Each supports `--revision`; omitting it selects the latest revision.
- **Treat get output as sensitive.** It may include credentials or Secret manifests in terminal scrollback. For a summary without names or values, `h compare values web --from 1 --to 2` counts added, removed and changed top-level keys. This is a kview extension, not a manifest diff.

`helm list` reads only Secret metadata (100 revisions per page, up to 100 pages and 32 MiB total). It selects the latest revision by Helm labels before applying filters and output limits; it does not inspect release contents. Each response is limited to 8 MiB. Commands for a named release also limit decoded revisions to 32 MiB combined. Incomplete results are not printed.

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
