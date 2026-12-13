# Contributing

This repository is currently developed primarily by a single maintainer.

Contributions are welcome, but the workflow is intentionally lightweight.

---

## Development workflow

1. Open an issue (optional but recommended for larger changes)
2. Make small, focused commits
3. Prefer clarity over cleverness
4. Verify context switching with synthetic kubeconfigs (no `.envrc` dependency)

---

## Prerequisites

- Docker, for the pinned build toolchain used by `make`, `make check`, `make build`, and `make build-release`
- Go 1.26+, Node.js 22+, and npm only for explicit maintainer debugging with `local-*` Makefile targets

---

## Code style

- Go:
  - follow standard `gofmt`
  - avoid premature abstractions
- UI:
  - React + MUI
  - keep components readable and local
  - avoid over-engineering state management

---

## Safety rules

Any feature that mutates cluster state (delete pod, restart workload, etc.)
must:

- be explicit (no hidden side effects)
- require a clear user action
- include a confirmation step
- surface errors clearly

---

## Review gates

Use these gates for pull requests, features, architectural refactors and AI-assisted changes:

- Look for an existing component, helper or pattern first. Extend or extract shared table logic, drawer layouts, action buttons and mutation dialogs rather than copying them.
- Follow the [UI guide](docs/UI_UX_GUIDE.md): use shared tokens, style helpers and layout shells instead of repeated inline styles. Compare density, drawer layout, action placement, typography and spacing with neighboring views.
- Check the [architecture](docs/ARCHITECTURE.md) and [read ownership map](docs/API_READ_OWNERSHIP.md) for changed reads, including POST queries, downloads and streams. Document the source, freshness and fallback, or explain why snapshot semantics do not apply. Update affected contracts and [operator Help](docs/user/CONTRACT.md) in the same change.
- Gate actions with `POST /api/capabilities`. Hide or disable forbidden actions and explain denials where needed. Route cluster mutations through `POST /api/actions` unless the architecture requires an exception.
- Use explicit interfaces, typed API responses and typed table rows instead of `any` or `as any`. Remove unused helpers, imports and orphaned components.
- Return structured errors, log important operations in Activity and surface mutation failures in the UI.
- Add tests for critical logic. Use the pinned Docker toolchain and the [verification tiers](AGENTS.md#verification-tiers) to select focused tests, `make check` or `make build` according to scope.
- Before merging, review the diff for duplication, architectural drift and unrelated changes. Resolve them or split the change.

### Standalone Node checks

After `make check` installs UI dependencies, run `make test-node` in a Git
checkout. CI runs this separately after either verification tier. The offline
allowlist in `scripts/test-node.mjs` includes Worker/SQLite, pure helpers and
fixtures that mock browser launch. Review imports and calls before adding a
file: built-UI tests, `dataplane-copy-collisions` and `scoped-privacy` require
a browser and are intentionally excluded. Never glob all `ui/e2e` tests here.

### Affected test preview

`make affected-plan AFFECTED_BASE=HEAD~1` compares committed trees (override
`AFFECTED_HEAD` for a historical diff). After the baseline and selector tests, CI runs
`make check-affected` on the merge checkout against the PR base or on the push
against its previous SHA. It skips already covered Go packages, logic tests and
selector tests. A complete selection of up to three additional Go packages and
ten mounted files runs sequentially by suite with a ten-minute step timeout.
Test failures and timeouts fail CI. Larger or incomplete selections warn and
list manual targets when known; they never run a truncated subset. Review shared consumers manually: directory and
filename matches are not a transitive dependency analysis. Empty, unknown or
partly unmapped diffs require review, not an automatic full run. For a complete
plan within an approved budget, use `node scripts/affected-tests.mjs BASE HEAD --run`
in the pinned container with the requested HEAD checked out and UI dependencies
installed. Skip duplicate runs when the extended suite already covers them.

### Risk checks

Apply only the rows relevant to the change. Use synthetic APIs, disposable stores and fixtures, not operator data.

- **Target identity:** Carry the initiating context and resource identity through the request, not the current global selection. Use one configuration generation per operation. Test same-named resources in different contexts and assert the actual destination. For destructive actions on a specific instance, require a server-side UID precondition where supported; never silently retry by name.
- **Async ownership:** Identify who cancels and releases each request, slot, socket or timer, including failed starts. Prevent overlapping polls and late results after close, delete or identity change. Test completion in reverse order and cancellation during handoff using barriers or controlled time, not sleeps.
- **Durable state:** Serialize conflicting writes by scope. Commit each logical local replacement or reset atomically before publishing its in-memory mirror. Test failure after a partial write, reopen and preservation of unrelated scopes. State what happens to pending edits on navigation.
- **Data integrity:** Keep control messages distinct from payloads. Bound bytes and retained work, not just rows or time. Test exact and exceeded limits, cancellation and partial results. Never silently truncate a command or present incomplete output as complete.
- **Cached and historical views:** Bind results to the accepted scope, filters, policy and time boundary. Test missing observations separately from zero, and ensure invalid filters or later evidence cannot mislabel earlier data.

---

## AI-assisted development

AI assistance is expected and encouraged.

Rules for AI-generated changes:
- Prefer narrow, reviewable diffs and do not reformat unrelated code
- Avoid incomplete patch fragments that cannot be applied or reviewed independently
- Keep documentation up to date
- Start with `AGENTS.md`, then read only the focused architecture, dataplane,
  read-ownership, keyboard, or UI contract relevant to the scoped change
- Do not call host `go`, `npm`, `node`, or `local-*` targets unless explicitly asked
- Never commit, amend, tag, push, or mutate Git history/remotes unless specifically requested and confirmed by the project owner
- Suggest conventional commit messages with meaningful bodies when asked

See `AGENTS.md` for the canonical execution contract.
