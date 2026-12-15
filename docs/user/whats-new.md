# What's New

This page is a curated summary of recent user-facing changes. It is meant for
the in-app Help view and website, while the full changelog remains in the
repository.

## Recent Highlights

- **v5.21.0 (2026-12-15):** Open **Local terminals → New Terminal** for supported
  read-only kubectl and Helm commands. Sessions keep their original context and
  namespace, with completion, command history and formatted JSON/YAML output.
  Inspect resources, follow logs and observe rollouts without a host shell.
- **Settings → Integrations → MCP** lets you grant trusted local agents read-only
  access to cached signals with per-context namespace scopes, expiry and
  revocation. Persistence across restarts is optional. History counts and
  Resource Map relationships each require separate, off-by-default access.
- Watch up to eight Pod containers together with colored container prefixes.
  Adding or removing one keeps other streams intact. Log filters highlight hits;
  **Match context** shows up to three buffered lines before and after each match.
- Use **Download logs…** to export selected containers and current, previous or
  both instances within line and time limits. Get text for one source or a ZIP
  for multiple sources without interrupting live logs. Partial archives identify
  omitted sources in `errors.txt`; byte limits still apply.
- **Dashboard → History** shows additions and removals separately, distinguishing
  first-seen discoveries and reclassified signals. **Expand chart** keeps data
  and selections intact, and returning to History reuses charts after checking
  recording policy. Missing evidence remains distinct from zero activity.
- Signal explanations are more compact and include failing rollout Pods.
  **Priority / source → All** pages through matching signals without a priority
  or recency cap; namespace search reaches beyond the current page.
- **Maximize activity panel** expands your workspace without restarting sessions.
  Pod actions retain their originating context, with improved terminal cleanup,
  session refresh and Job debugging recovery.
- Open **Cluster details** to inspect context information and a credential-free
  kubeconfig template. If an explicitly chosen forwarding port is busy, select
  **Use a free port** to retry.
- Settings cards support title-based reordering and clearer add/edit flows;
  resets require confirmation and pending History edits survive tab changes.
  Namespace favourites update without a list reload. Seasonal header logos are
  on by default and can be disabled in **Appearance**.
- Resource lists distinguish filtered results from unavailable data, and Pod
  detail errors offer in-place retry. Helm management and recovery use Helm 4,
  with more reliable local release inspection in large namespaces.

## Full History

See [CHANGELOG.md](https://github.com/korex-labs/kview/blob/master/CHANGELOG.md)
in the repository for the complete release history.
