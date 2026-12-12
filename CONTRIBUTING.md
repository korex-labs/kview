# Contributing

This repository is currently developed primarily by a single maintainer.

Contributions are welcome, but the workflow is intentionally lightweight.

---

## Development workflow

1. Open an issue (optional but recommended for larger changes)
2. Make small, focused commits
3. Prefer clarity over cleverness
4. Verify context switching with multiple kubeconfigs (no `.envrc` dependency)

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
- Check the [architecture](docs/ARCHITECTURE.md) and, for new or changed GET routes, the [read ownership map](docs/API_READ_OWNERSHIP.md). Update affected contracts and [operator Help](docs/user/CONTRACT.md) in the same change.
- Gate actions with `POST /api/capabilities`. Hide or disable forbidden actions and explain denials where needed. Route cluster mutations through `POST /api/actions` unless the architecture requires an exception.
- Use explicit interfaces, typed API responses and typed table rows instead of `any` or `as any`. Remove unused helpers, imports and orphaned components.
- Return structured errors, log important operations in Activity and surface mutation failures in the UI.
- Add tests for critical logic. Use the pinned Docker toolchain and the [verification tiers](AGENTS.md#verification-tiers) to select focused tests, `make check` or `make build` according to scope.
- Before merging, review the diff for duplication, architectural drift and unrelated changes. Resolve them or split the change.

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
