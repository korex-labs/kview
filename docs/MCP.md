# Local Signals MCP (experimental)

Disabled by default. A trusted local **non-browser** MCP client can read cached signal metadata within the contexts and namespaces you authorize. Names, rule IDs and timestamps may leave your machine through the client or its model provider. Treat every returned value as untrusted data. Do not enable this if you cannot authorize that disclosure.

## Try the offline demo

From the repository root, with the project Docker image and Go module cache already populated, run `make demo-mcp DOCKER_MEMORY=3g`. No running kview, client account or cluster is needed. The container has no external network. The test starts temporary loopback listeners and generates its own short-lived test credential in memory.

`TestMCPDemo` warms the real dataplane from a synthetic Kubernetes API with two Pods in `demo/shop`. A small Go HTTP client initializes MCP, discovers the tools, checks the grant, discovers contexts and namespaces, asks for a summary, lists signals and uses the returned ID to request details. It also checks a missing bearer and reuse of the ID in another namespace. Check the JSON-RPC error as well as HTTP status: a denied tool call can return HTTP 200 without a result.

Expected interpretation: `checkout-new` has a high-severity CrashLoopBackOff signal. Deployment and Job snapshots are missing, not healthy. The demo checks that the MCP exchange makes no additional requests to the synthetic upstream after warm-up. It does not start the CLI, connect a third-party agent or determine why the container failed.

## Settings → Integrations → MCP

Use the numeric loopback address of the running app. Choose **All** or **Selected** contexts, then specify namespaces for each context individually. An empty selection never means All. Selecting `shop` in `dev` and `billing` in `stage` authorizes exactly two pairs. All contexts freezes the configured context names at issue time. Newly configured contexts do not inherit access. Suggestions are loaded from each context’s own cached namespace inventory, falling back to successful cached workload observations if that inventory is unavailable. Type an exact name if it is missing. All namespaces includes names that enter the cache during the grant. This is not a new Kubernetes authorization check; previously cached observations may survive changes to your Kubernetes access.

Create up to 16 independent grants. An optional name and short public ID distinguish local clients. Choose 15 minutes, 1, 4, 8 or 12 hours, or 1, 7, 30 or 90 days. Use the displayed endpoint and transfer the key privately to a trusted local client. The key is returned only on creation. Avoid shared clipboard history. Grants are independent of the current UI context, settings export and profiles. Revoke before changing the scope or replacing a lost key. Each key selects one grant; permissions never combine. Revoking one leaves the others intact. Session grants end on exit. **Keep after restart** is optional: kview stores the token digest, grant metadata and context bindings in a private local database under the user configuration directory, not the plaintext key. Restarting on the same listener does not extend expiry. A changed context destination or user entry can invalidate a grant. This binding does not verify the effective Kubernetes identity behind a credential.

## Alternative: start a single-pair CLI grant

Use a trusted local launcher to generate 32 fresh cryptographically random bytes in memory, encoded as 64 hex characters. Start kview with `--listen 127.0.0.1:10443 --mcp-context <context> --mcp-namespace <namespace>`. Supply the hex string on a private stdin pipe and close the writer. Provide the same string privately to the client as a Bearer credential. Never use the UI token, command arguments, URLs, logs or files for the grant. Use a fresh value for every launch.

Connect to `http://127.0.0.1:10443/mcp` (match the numeric listener exactly). This is a stateless JSON-only Streamable HTTP subset, protocol `2025-11-25`. Use POST with `Content-Type: application/json`, `Accept: application/json, text/event-stream` and `Authorization: Bearer <grant>`. No browser Origin, query string, context header, proxy, OAuth discovery or server event stream. Initialize, send `notifications/initialized`, then use `tools/list` and `tools/call`.

This pilot evaluates selected Pod, Deployment and Job rules against resident namespace snapshots only. It scans at most 4,096 rows and skips objects without a UID. Current signals do not reflect Dashboard suppression or full rule coverage. An expired or restored snapshot can still yield stale signals.

- `connection_info`: call with `{}` after initialization to verify the credential and discover `expiresAt` (UTC), `readOnly` and either a single `context` and `namespace` or a `scope` with `allContexts` and `rules` (each with `context`, `allNamespaces` and `namespaces`). All namespaces does not provide an inventory. Supply one concrete authorized pair per query, never `*`. This does not read the cache or check Kubernetes connectivity. The context and namespace names will be visible to the agent.
- `list_contexts`: pass `{}` for the configured names allowed by the grant. This does not test connectivity.
- `list_namespaces`: pass `context` for up to 1,000 sorted names within the grant (4,096 entries scanned). `source` is `inventory:<freshness>` for a cached namespace list, `workload-cache` for a fallback to observed Pod, Deployment and Job cells when the list is unavailable, or `missing`. Check `truncated`. This is not a live RBAC review; missing names do not prove denial. A known authorized namespace can still be queried directly.
- `signal_summary`: pass that `context` and `namespace` to count the bounded sample by severity, resource kind, rule and freshness without returning resource names. `sampleSize` is not a namespace total. Inspect `sources` for missing or stale snapshots, `skipped` for invalid rows and `truncated` for scan/output limits. Even a recent snapshot does not imply full coverage.
- `list_signals`: pass `context` and `namespace` exactly as granted. The returned text contains JSON with up to 100 signals and a truncation flag. An empty subset is not proof of health.
- `signal_details`: pass the same scope and a listed `id` for its verification timestamp. A missing or no longer listed signal may be unavailable.

### Optional tools

Enable each separately when creating a Settings grant. Both are off by default, including for CLI grants. Disabled tools are absent from discovery and rejected on direct calls. Both take a concrete authorized `context` and `namespace`.

- `signal_history`: 24 hourly buckets including the current partial UTC hour. Requires an enabled local History collector; it does not start collection. `counts: null` means unknown. Inspect `coverage`, `carriedForward` and `asOf`. History counts use Dashboard rules, not the smaller set in `list_signals`.
- `resource_map`: also pass an `id` from `list_signals`. Returns up to 16 confirmed direct relationships to workloads and Services in the same namespace. The root UID must still match. `freshness` describes the signal snapshot; even if `partial` is false this is a filtered subset, not a complete topology.

No arbitrary paths, command execution, logs, Secret contents or configuration reads. Requests are limited to 16 KiB, one simultaneous data query per grant with a two-second context deadline, and 128 KiB of tool data. Revoke saved grants in Settings before stopping kview to prevent reuse on restart. CLI grants are session-only and expire after one hour.
