# Roadmap

## Current focus: problems operators see in their clusters

- **Resource inspection:** use feedback from storage, Pod disruption budgets, Service endpoints and control-plane inspection to identify where an operator still has to leave kview. Add a resource or link when it answers a concrete question; don't add a background cluster scan just to populate a drawer.
- **Signal accuracy:** prioritize cases where a workload looks healthy or progressing despite contrary evidence. Keep a reported failure distinct from incomplete coverage or an observation that has gone stale.
- **Experimental History:** validate long-range queries and sparse observations on larger clusters. Measure query cost and storage growth before changing limits. The [History design](SIGNAL_HISTORY_DESIGN.md) describes the existing feature.

## Deferred, not scheduled

- Local runbook links, saved investigation workspaces and incident reports: revisit if operators need to carry evidence beyond the existing Notes, snapshots and exports.
- Focused impact paths: revisit if the existing Resource Map does not answer a specific dependency question.
- Hosted multi-user access: deferred pending a concrete deployment need and per-user authorization guarantees. See the [architecture proposal](IN_CLUSTER_AUTH_ARCHITECTURE.md).

For shipped changes see the [changelog](../CHANGELOG.md); for current behavior see the [operator guide](user/index.md).
