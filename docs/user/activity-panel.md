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
open at once and are represented as tabs inside the Activity Panel. Pod Debug
sessions use the same terminal surface. Explicitly closing a connected Pod Debug
terminal first sends `exit` to its shell; an ordinary connection loss does not
guarantee that the ephemeral container has terminated.

Choose **New Terminal** from the header terminal menu for a local read-only `kubectl` (alias `k`) session. It keeps its original context and namespace when you switch the main view. Use `-n` to override the namespace for one command. Up/Down recalls commands from this session; Ctrl+C interrupts its current command. The timestamp in the prompt marks completion; only `$` changes color with the result.

Use `k get` (or `k list`) to read resources, `k describe TYPE/NAME` to inspect one object, and `k logs POD -c CONTAINER -f` to follow one container. `k events`, `k api-resources`, `k api-versions`, and `k version` are also available. Press Tab after `k get ` for types advertised by the session's cluster, including custom resources. Discovery lists types, not object names or access grants; Kubernetes still checks permissions when you run a command. Other inspection commands include `explain RESOURCE.FIELD` (OpenAPI v3), `top pod` and `top node` (when metrics are available), and `cluster-info`. Use `rollout history` or `rollout status` for a named workload. `wait` observes a named resource for creation, deletion, or a condition; waits are bounded and can be interrupted with Ctrl+C. This is not a host shell or a complete kubectl CLI: mutation, arbitrary API paths and proxy access are not supported.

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
