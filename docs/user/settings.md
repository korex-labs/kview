# Settings

kview settings are stored in the browser profile through localStorage. Settings
are auto-saved as soon as a control changes. There is no separate **Save**
button. Settings can be exported and imported as JSON. New commands and actions are saved only when you choose **Add**;
**Cancel** or Escape discards the draft. Adding an exclusion rule or condition
updates the exclusions editor; choose **Save exclusions** to apply the rules.
Imports also require confirmation: uploading or pasting opens a section-by-section preview with
expandable differences and **Apply** / **Cancel**, not a native confirmation.
Only selected sections are applied. Preview may read remote records, but writes
start only on Apply; cancellation cannot undo remote writes already completed.
See [Import / Export](import-export.md) for formats, normalization warnings, and
server-side validation limits.

## What This Is For

Settings control local kview preferences, optional UI behavior, custom operator
workflows, and dataplane policy. Settings are local to the browser profile
unless exported and imported elsewhere.

Settings tab groups scroll when space is limited, with overflow arrows available
on narrow/mobile screens. Tab labels and keyboard navigation remain available.

To reorder cards, drag a card by its title and drop it on another card in the same list.
You can also activate the title with a click, Enter, or Space and choose a numbered
position. In the Signals tab, the positions follow the visible filter results and
changes apply to the selected settings scope.

## Appearance And Workflow

Dashboard, resource lists, main navigation, Settings/Help navigation and content,
and ordinary resource drawer panels use scrollbar colors matched to the current
light or dark theme. This includes Namespace Overview, custom-resource Spec/Status
outer panels, Helm chart version lists, Recovery, Release Notes and outer Resource
Map panels. This is automatic, not a separate setting. Width and visibility follow
your browser and operating system. Nested code viewers, YAML editors, terminals,
logs and graph controls keep their existing scrolling behavior and styling.

Appearance settings currently include:

- **Seasonal logos**: on by default. Hover over the decorated logo or focus it with the keyboard to see the occasion. On February 13, a birthday cake celebrates kview v1.0.0 (2026), taking precedence over the Valentine’s Day heart for that day. Turn seasonal logos off to keep the original header logo year-round without a holiday tooltip.
  Dates follow your browser’s local calendar. The header shows a heart February 8–14, a mimosa
  March 5–8, and eggs from two weeks before Western Easter through Easter Sunday. A witch hat
  appears October 15–31, a Christmas cap December 15–26, and a New Year firework December 27–January 1.
  One-day overlays take priority: a birthday candle for Kubernetes on June 6, `>_` for Sysadmin Day
  on the last Friday in July, and `{}` for Programmer’s Day on day 256 (September 12 in leap years,
  September 13 otherwise).
- **Check for kview updates**: optional and off by default. When enabled, kview
  asks the local backend for the latest release while the app is open and shows
  an update notice in the sidebar when the running version is older. Metadata
  comes from `korex-labs.com`, with a direct GitHub fallback if unavailable, and
  is cached for six hours, including across browser reloads. Development and
  commit-hash builds also fetch release metadata, but do not show an update
  notice because their version cannot be compared with a release tag. Update
  checks do not create an installation ID or send statistics.
- **Share anonymous installation statistics**: optional and off by default.
  Independent of update checks. Consent stays in this browser; profiles,
  imports, exports, and transfer bundles cannot enable it. See the privacy and
  retention details below.
- **Smart YAML collapse**: on by default. When enabled, YAML panels collapse
  noisy sections such as managed fields and expose fold controls in code blocks.
  Turning it off renders YAML without those automatic folds.
- **Smart namespace sorting**: optional and off by default. When enabled, the
  namespace selector prioritizes recently used favourites, then other
  favourites, recent namespaces, and finally the remaining namespaces. When
  disabled, namespaces use the normal alphabetical sort.
- **Combined dashboard signal filters**: optional and off by default. When
  disabled, selecting a dashboard signal chip replaces the current signal
  filter. When enabled, non-derived signal chips can be combined; kview sends
  the selected filters together and narrows the remaining chip choices to the
  matching signal set.
- **Dashboard favourite namespace filters**: optional and off by default. When
  enabled, the dashboard signal filters include chips for namespaces marked as
  favourites in the active context.
- **Dashboard recent namespace filters**: optional and off by default. When
  enabled, the dashboard signal filters include chips for recently visited
  namespaces in the active context.
- **Recent menu**: optional and off by default. When enabled, the side
  navigation shows a Recent group above the normal resource groups. The
  **Recent menu limit** setting controls how many recently opened resource
  sections appear there.

Performance Diagnostics is a separate settings section on the Appearance page.
It can collect browser long-task samples and capture a diagnostic JSON snapshot
when explicitly enabled.

Some UI preferences are still persisted locally even though they are not edited
from the Appearance form. For example, context and namespace selection,
collapsed sidebar groups, resource drawer width, and Activity Panel open state
and height are saved from direct interaction with those UI elements.

Saved resource views are also stored locally. They are created from resource
list toolbars and are included in full settings export/import.

## Text Viewer Size

Use **Decrease text size**, **Increase text size**, and **Reset text size** in the
bottom-right overlay inside read-only code/YAML, Pod logs, runtime logs, and YAML
diff previews. These icon-only controls stay visible while scrolling, without a
size label or an extra footer. The size changes in 1 px steps from 10 to 24 px; the default and reset
size is 13 px. One preference updates mounted viewers together and survives
reloads, operator profiles, and full settings export/import. Help code fences
use the same size without repeated controls.

Sizing does not change copied text, YAML folds, log filters, or stream options,
and does not reconnect Pod logs. Ordinary fields and metadata, editable YAML
and JSON inputs, and terminal sessions keep their own typography.

## One-Time Optional Invitation

After authenticated startup selects a context, **Optional updates and statistics**
may appear once in this browser. It does not cover startup loading, errors, or
missing-context diagnostics, and does not wait for namespace inventory to load.
Both switches start off and are independent: **Apply selected** enables only the
options you chose. Nothing is sent and no installation UUID is created merely
by opening the invitation or changing its switches.

**No thanks**, the close button, <kbd>Escape</kbd>, or clicking outside the dialog
discard the draft choices without changing existing preferences. The invitation
will not return after reloads or release upgrades. Browsers with either option
already enabled also permanently skip it. The decision is stored separately from
settings, profiles, imports, and exports; resetting settings does not reset it.
Clearing this site's browser storage can make the invitation appear again. If
storage is unavailable, the invitation fails closed and does not enable outreach.

You can change either option later in **Settings → Appearance**. Declining does
not restrict Kubernetes functionality. Expand **Privacy and retention details**
in the invitation, or read the details below before enabling statistics.

## Installation Statistics And Privacy

When **Share anonymous installation statistics** is enabled, an authenticated,
visible kview tab asks the local backend to report its version and a random
installation UUID to `korex-labs.com`. No cluster, context, namespace, resource,
kubeconfig, hostname, or user data is included. Development builds report
`development`, not a commit hash. Cloudflare derives country from the backend
connection, which may be a server or VPN exit rather than your browser location.
As with any HTTPS service, the provider sees the source IP; the Worker does not
store IPs or user agents in the statistics database.

The backend generates the UUID only after consent, in
`kview/installation-statistics.json` under the operating system's user config
directory. The identity and retry state survive restarts. Use only one backend
process per config directory; tab requests within that process are serialized.
Shared config directories across concurrent backend processes are not supported.

Successful reports are deduplicated for the current UTC day and last reported
version. A version change (including rollback) can send another report. Each
version has at most three attempts per day, with failed attempts retried no
sooner than 15 minutes later, only while a consenting tab is visible. There are
no backend timers or sends after the UI closes. Unchecking the option aborts
pending requests and stops future sends; it cannot retract an already received
report. Storage failures skip reporting rather than generating temporary IDs.

The service keeps one raw activity row per installation per UTC day for 90 days
(hourly, bounded cleanup may take longer to clear a backlog). Same-day version
changes move that day's count to the last reported version/country bucket.
Non-identifying daily aggregate counts are retained indefinitely. A compact
pseudonymous registry containing the UUID, first/last report timestamps, and
latest reported version/country is also retained indefinitely so a returning
installation is not counted as new. The random identifier is therefore not a
claim of irreversible anonymity. Turning consent off does not delete previously
reported data or the local ID.

Failures are silent and do not block Kubernetes work or update checks. If the
collection endpoint is unavailable, leaving this option off keeps all ordinary
kview functionality available.

## Integrations: MCP

Use **New grant** to allow a trusted local agent to read cached signal metadata. Copy the credential before clicking **Done**. In the active grants table, use **Details** to review individual namespace rules or **Revoke** to confirm removal of a specific grant. Choose all or selected contexts. Each context has its own **All** or **Selected** namespace rule. For example, grant all namespaces in `dev` but only `shop` in `stage`. All contexts includes only contexts configured at creation. Namespace suggestions come from the individual context’s cache, not the currently open context. You can enter names manually when the inventory is incomplete.

**Optional read access** lets you share hourly namespace signal counts from enabled History and direct workload and Service relationships from Resource Map independently. Both are off by default. History can include observations made before the grant.

For multiple contexts, multiple namespaces or any **All** selection, review the scope and select **I authorize this wide access**. Changing the grant clears this confirmation.

Create up to 16 active grants on the same endpoint. At the limit, wait for a grant to expire or revoke one you no longer need. Optionally name each client, choose a lifetime from 15 minutes to 90 days, grant access and transfer the one-time key privately. Names and timestamps may reach the agent’s model provider. Revoke access to change scope or replace a lost key. Switching profiles does not revoke or extend access. Revoke affects only the selected grant. Stopping kview ends session grants. Select **Keep after restart** to store a token digest and scope locally until expiry or revocation; the key itself is not saved. This feature requires a numeric loopback listener.

## Profiles

Profiles are local snapshots of kview settings sections. Create a profile from
the current settings when you want to preserve a workflow setup, such as daily
monitoring, incident triage, or Helm review.

Profile snapshots include appearance, keyboard, smart filters, resource tags,
links and macros, saved views, custom commands, Pod Debug defaults, custom
actions, and dataplane settings. The profile library itself is not nested into
snapshots.

Applying a profile replaces those captured settings sections and marks that
profile as active. Updating a profile overwrites its snapshot with the current
settings. Deleting a profile removes only that local snapshot.

## Keyboard

Keyboard settings provide a complete, searchable action catalog rather than a
small set of optional toggles. Choose a preset as the starting point:

- **kview Classic** preserves the familiar kview navigation, table, activity,
  command-mode, and drawer shortcuts.
- **Vim/k9s** emphasizes Vim-style table movement and operator navigation.
- **Browser Safe** uses modifier-first global bindings to reduce conflicts with
  normal typing and browser shortcuts.

Each action can have multiple bindings, and each binding may contain several
key chords. Use **Add** to record a binding, remove individual bindings, choose
**Disable** to replace the preset bindings with none, or **Reset** to inherit
that action from the selected preset again. **Reset built-ins** removes all
built-in overrides while preserving bindings for custom definitions.

Changes are staged locally in the editor. **Apply keyboard changes** becomes
available only when the draft differs from the saved settings and has no exact
or prefix collisions. **Cancel keyboard changes** discards the draft. Reserved
browser or operating-system combinations are warnings; malformed bindings and
collisions are errors.

Use the search field to find actions by label, group, stable ID, or scope, and
page through the matching catalog. Press <kbd>?</kbd> in the app to see the same
compiled effective bindings. While a resource drawer is open, Help also shows
only contextual actions currently available for that resource.

Older saved Vim, home-row, and single-letter-search preferences are migrated to
behavior-equivalent preset overrides when loaded.

## Smart Filters

Smart filters are optional quick-filter chips generated from list rows. They
are enabled by default, but only appear when configured rules match enough rows
to meet **Minimum rows per chip**.

Rules are evaluated in order. Each row stops at the first matching rule, so
more specific rules should be placed above broader rules. A rule can be scoped
by context, namespace, and resource type when it should not apply globally.

When smart filters are disabled, resource lists still support normal text
filtering, but generated quick-filter chips are hidden.

## Resource Tags

Resource tags are optional and off by default. They are stored only in kview
settings; they are never written to Kubernetes resources.

When **Enable resource tags** is on, supported resource lists show a Tags
column and supported drawer headers show tag controls. Tags can be assigned to
individual resources.

When **Show tag quick filters** is on, resource list quick filters include tag
chips from visible rows when both **Resource Tags** and **Smart Filters** are
enabled.

When **Inherit namespace tags** is on, namespace-scoped resources also show tags
assigned to their namespace. Inherited tags are shown differently from direct
resource tags and do not create Kubernetes labels or annotations.

Use the **Auto-Tagging** tab to assign existing tags automatically from resource
names, label values, or annotation values. Auto-applied tags are shown
differently from direct and namespace-inherited tags, and they do not change
the direct tag assignment menu state.

When **Cleanup missing resource assignments** is on, a fresh list that confirms
a resource is gone removes direct tag assignments in that visible scope.

## Links And Macros

Links & Macros are optional and off by default. They are stored only in kview
settings.

When **Enable resource macros** is on, kview can resolve manual macros and
macros extracted from supported resource drawer data. Manual macros can be
scoped globally or to a context, namespace, node, or resource. Extracted macros
can read a resource name, label, or annotation with a regular expression.

When **Enable dynamic links** is on, supported resource drawers show links
whose URL templates resolve completely. Links with missing macros are hidden.
Rendered links appear in the drawer header under the title, next to any tag
summary.
In drawer headers that support local resource tags, the macro edit control can
assign manual macros to the current namespace, pod, or resource without typing
the scope by hand. The same menu can show inherited and extracted macros when
that extra context is needed.

## Pod Debug & Commands

Open **Pod Debug & Commands** in the Settings menu for both Pod Debug defaults
and reusable container commands.

### Pod Debug

- **Enable Pod Debug** controls whether Pod drawers show the **Debug** action.
- **Default debug image** supplies the initial image in the launch dialog.
- **Default shell** supplies the absolute shell path used as the ephemeral
  container command.

These are browser-local defaults, not a cluster allowlist or authorization
policy. The launch dialog still checks Kubernetes permissions and the backend
still relies on Kubernetes RBAC and admission for the final operation. Full
settings export/import includes them, and **Pod Debug defaults** is available as
an explicit Settings transfer section.

### Custom Commands

Custom commands run against matching pod containers. Define the command, output
format, target matching rules, and safety level.

## Custom Actions

Custom actions apply configured workload changes such as setting environment
variables, unsetting environment variables, changing images, or applying JSON
or merge patches.

## Dataplane

Dataplane settings control snapshots, cache persistence, observers, namespace
enrichment, all-context enrichment, background concurrency, metrics, and signal
thresholds. Use profile presets first, then tune individual values only when
the cluster size or permissions require it.

Signal display priority is controlled by moving signal cards up or down in the
Signal Catalog. Higher cards are considered earlier when signals have similar
severity and freshness.

Each signal card also has **Exclusions** for suppressing expected noise from
specific resources. A badge on the button shows the number of effective rules
for the selected global/context scope; a neutral badge means every stored rule
is currently disabled. Rules are combined with OR; conditions inside a rule can
use **Match all** (AND) or **Match any** (OR). Conditions can match resource
name, namespace, an exact label key, or an exact annotation key. Values use
RE2 regular expressions; label and annotation conditions can alternatively
test whether the key exists.

Global rules are inherited by every context. A context can replace the global
set, explicitly save an empty set to clear it, or return to inheritance with
**Use global rules**. **Preview matches** evaluates the draft against cached
raw signal candidates only and does not read Kubernetes or change settings.
Saving an exclusion suppresses the signal before counters, health projections,
drawers, and new signal-history observations. Existing history, Signal Memory,
acknowledgements, and Investigation Snapshots are retained.

For a faster workflow, select **Exclude this signal** directly on a signal row.
kview opens this editor for the correct signal type and prefills exact anchored
namespace and resource-name conditions. Current-context scope is the safe
default; select **Global default** to write the rule to the global signal policy.
Contexts with their own replacement rules remain isolated from that policy.
Global-default preview still evaluates cached candidates from the active context
only; it is not a cross-context scan.

### History

Open **Settings → Dataplane → History** and use the shared **Global defaults** /
**This context** selector. History settings are saved on the machine running kview, separately
from browser profiles and other Dataplane controls. Global defaults apply to
inheriting contexts, including newly added contexts; context edits override only
changed fields. **Reset to global defaults** removes this context's overrides.

Switching tabs within Settings keeps pending History edits for the same scope
and context. Wait for the save to finish before changing scope or context,
or closing Settings.

- **Record signal history** is off by default. Turn it on to collect Dashboard
  signal observations and store resource identities and transitions locally.
  Turning it off stops recording and hides graphs without deleting retained data.
- **History retention** selects 30 or 90 days. History records the full Dashboard
  signal population after Dashboard policy filters, including Node and namespace
  signals. Dataplane enrichment controls upstream cached data, not a separate
  History filter. History never makes additional Kubernetes reads.
- **Retained size (MiB)** limits retained signal payload per context (default
  256 MiB; whole numbers from 64 to 2048). Press Enter or leave the field to
  save. The age or size limit can remove older hours, whichever is reached
  first. Raising either limit cannot restore them. The database file includes
  overhead and need not shrink when hours are removed.
- Edits autosave after a short pause and read back the saved settings before confirming. Rapid edits are
  serialized; conflicts keep your latest edits for explicit **Retry settings** or
  **Discard edits**. Opening the tab never saves, enables or resets consent.
  Read-only mode locks editing. Startup failures name affected contexts: saved
  defaults remain durable even if collection cannot start in another inheritor.
- Identity generations belong to exact contexts, are created by kview, and
  are never copied from global defaults. Applying an unrelated browser profile
  cannot turn on recording.

On upgrade from the two-switch settings format, kview enables recording only where both switches were effectively on after applying context overrides. It preserves the original `settings.json` as `settings.json.pre-unified`; the history database does not need conversion. For a downgrade, stop kview and review that backup before restoring it: it does not reflect recording permissions revoked after the upgrade.

An unreadable, malformed or unsupported History settings file disables only History;
kview still starts. **History** shows the recovery error and blocks edits so that
autosave cannot overwrite unreadable consent. Such files are not automatically replaced or deleted. Check `kview/local-history/settings.json` under your user
configuration directory (on Linux, `${XDG_CONFIG_HOME:-$HOME/.config}`). To reset
History explicitly, stop kview, move that file aside as a backup, restart, then
opt in again. This leaves history database files untouched; incompatible databases
have their own separate recovery message.

Disabling preserves stored data but stops collection and denies history reads until
re-enabled. It does not reset identity. Shortening retention prunes during successful
publication or maintenance; increasing it does not restore deleted observations. View the four charts
in **Dashboard → History**; there is no settings gear on that dashboard.
See [Dashboard and signals](dashboard-and-signals.md#collection-settings) for scope,
coverage and privacy details.

## Runtime Signal Suppressions

**Snooze 1 hour**, **Snooze 1 day**, and **Ignore until changed** are runtime
operator decisions made from signal rows, not Dataplane settings. They belong
only to the active context and do not inherit from global settings. They are also
separate from acknowledgements, static exclusions, operator profiles, full
profile backups, and global/context signal overrides.

Use **Settings → Import / Export → Signal suppressions** to transfer these
records independently. Export captures the active context. During import,
`sourceContext` identifies where the bundle came from but is informational only:
kview always writes selected suppressions into the currently active context.
After import, review the active suppressed rows and choose **Show now** for any
decision that should not apply there.

See [Dashboard And Signals](dashboard-and-signals.md#snooze-and-ignore-until-changed)
for the operator workflow and
[Import / Export](import-export.md#signal-suppression-transfer) for validation,
strategies, and result counts. Engineering contracts are in
[Dataplane](../DATAPLANE.md#runtime-signal-suppression) and
[API read ownership](../API_READ_OWNERSHIP.md#4-local-operator-knowledge-reads).

## Permission And Data Notes

Most settings only change local UI behavior. Dataplane settings can change how
aggressively kview reads cluster data in the active context. Custom Commands and
Custom Actions can trigger Kubernetes API calls or container exec sessions only
when the selected resource and RBAC permissions allow them.
