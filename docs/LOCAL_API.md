# Local kview API pilot

[openapi.json](openapi.json) is the source of truth for clients of the local
kview server, not the Kubernetes API. Use the origin of your running kview
instance. Only the two operations under `paths` are in this pilot. The relative
server URL assumes the document is used with that origin; override it when
importing the file into a client. Any Postman collection should be derived from
this document, not maintained separately.

## Requests

Supply the local kview bearer credential at runtime, not a cluster credential.
Never put credentials in the URL, examples or logs. Send exactly one nonblank
`X-Kview-Context` header naming a configured context. Neither operation needs a
context switch. The examples below are request templates: substitute the local
credential in memory and replace `first` with a known context. The regression
fixture uses `first` with namespace `one`.

```http
GET /api/cluster/details HTTP/1.1
Authorization: Bearer <local-credential>
X-Kview-Context: first
```

Expect `200 application/json` with the `ClusterDetails` object in the spec.
`user` is a configuration name, not a credential. `endpoint` is the origin only
or empty. `namespace` can be empty. `checkedAt` is the UTC check time. Metadata
comes from the local context registry, not a dashboard snapshot. A bounded live
version probe can report `reachable`, `forbidden` or `unavailable`; `unknown`
includes skipped probes (exec or auth-provider) and unusable results. Only a
reachable result includes a nonempty `version`. A failed probe is not an HTTP
failure of the metadata request.

To reproduce a refusal, omit Authorization from the same request. Expect
`401 application/json` with `{"message":"unauthorized"}`. With authorization,
a missing, blank or repeated context returns 400 and an unknown name returns 404.
Use status codes rather than matching message text.

```http
POST /api/console/run HTTP/1.1
Authorization: Bearer <local-credential>
X-Kview-Context: first
Content-Type: application/json

{"namespace":"one","line":"help"}
```

No query string is allowed. Send exactly one JSON object with both string
fields. An empty namespace selects `default`, not the context's namespace.
The console is a restricted command interpreter, not a shell. Before streaming,
expect the same JSON error shape: 400 for invalid headers, query, invalid JSON,
unknown fields or a body over 50,176 bytes; 401 for missing/invalid bearer;
404 for unknown context; 413 for a decoded command over 8,192 UTF-8 bytes;
503 for unavailable registry or context configuration.

## Reading console output

**HTTP 200 means the stream started, not that the command succeeded.** OpenAPI
3.1.1 describes the `application/x-ndjson` body as a string, not an array.
`x-frameSchema` points to the schema for each LF-delimited JSON record.
Buffer across transport chunks; append `text` by channel without inserting
newlines. Output records may interleave. A complete stream ends with exactly
one `exit`: code 0 means success, 1 means failure. EOF without `exit` means
incomplete. For example, change `line` to `unsupported` to get a failure:

```jsonl
{"type":"stderr","text":"expected kubectl, k, helm or h\n"}
{"type":"exit","code":1}
```

`help` instead produces `stdout` followed by `{"type":"exit","code":0}`.

## Inventory and regression checks

`x-route-inventory` lists method and chi pattern for every `/api/` route:

- `supported`: documented JSON operations.
- `stream`: console NDJSON, workload live SSE, log download and WebSocket
  upgrades (`/ws` for terminal, pod logs and job runs). Only console NDJSON
  is supported here. WebSockets are not ordinary JSON responses.
- `internal`: other UI endpoints, with no external stability guarantee.

When registering or removing a route, update the inventory explicitly. To
publish an operation, also update `paths`, schemas and the router regression.
[Read ownership](API_READ_OWNERSHIP.md) covers data sources separately.

```sh
go test -p 2 -parallel 2 ./internal/server -run '^TestOpenAPI' -count=1 -v
```

`TestOpenAPIRouteInventory` compares the inventory with `chi.Walk` on the real
router. `TestOpenAPISchemaDrift` checks pilot security, parameters, references
and constraints. `TestOpenAPIRouterContract` checks actual responses, errors
and NDJSON records against the closed pilot schemas using a disposable config
and a synthetic TLS upstream. These checks are scoped to this contract, not a
general OpenAPI validator. No running kview instance or cluster is needed.
