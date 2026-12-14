import type { Route } from "@playwright/test";

type JSONValue = null | boolean | number | string | JSONValue[] | { [key: string]: JSONValue };

const resourceKindByPath: Record<string, string> = {
  contexts: "context",
  namespaces: "namespace",
  nodes: "node",
  pods: "pod",
  deployments: "deployment",
  daemonsets: "daemonset",
  statefulsets: "statefulset",
  replicasets: "replicaset",
  jobs: "job",
  cronjobs: "cronjob",
  horizontalpodautoscalers: "hpa",
  services: "service",
  ingresses: "ingress",
  configmaps: "configmap",
  secrets: "secret",
  serviceaccounts: "serviceaccount",
  roles: "role",
  rolebindings: "rolebinding",
  clusterroles: "clusterrole",
  clusterrolebindings: "clusterrolebinding",
  persistentvolumes: "pv",
  persistentvolumeclaims: "pvc",
  customresourcedefinitions: "crd",
  helmreleases: "helmrelease",
  helmcharts: "helmchart",
};

const kindByObjectKind: Record<string, string> = {
  Namespace: "namespace",
  Node: "node",
  Pod: "pod",
  Deployment: "deployment",
  DaemonSet: "daemonset",
  StatefulSet: "statefulset",
  ReplicaSet: "replicaset",
  Job: "job",
  CronJob: "cronjob",
  HorizontalPodAutoscaler: "hpa",
  Service: "service",
  Ingress: "ingress",
  ConfigMap: "configmap",
  Secret: "secret",
  ServiceAccount: "serviceaccount",
  Role: "role",
  RoleBinding: "rolebinding",
  ClusterRole: "clusterrole",
  ClusterRoleBinding: "clusterrolebinding",
  PersistentVolume: "pv",
  PersistentVolumeClaim: "pvc",
  CustomResourceDefinition: "crd",
  HelmRelease: "helmrelease",
  HelmChart: "helmchart",
};

const valueKindByKey: Record<string, string> = {
  active: "context",
  authinfo: "user",
  authInfo: "user",
  cluster: "cluster",
  context: "context",
  contextname: "context",
  contextName: "context",
  container: "container",
  controllername: "controller",
  controllerName: "controller",
  host: "host",
  hostname: "host",
  image: "image",
  imageid: "image",
  imageId: "image",
  ip: "ip",
  name: "resource",
  namespace: "namespace",
  node: "node",
  nodename: "node",
  nodeName: "node",
  pod: "pod",
  podip: "ip",
  podIp: "ip",
  podname: "pod",
  podName: "pod",
  release: "helmrelease",
  service: "service",
  serviceaccount: "serviceaccount",
  serviceAccount: "serviceaccount",
  targetcluster: "cluster",
  targetCluster: "cluster",
  targetnamespace: "namespace",
  targetNamespace: "namespace",
  resourceName: "resource",
  scopeLocation: "resource",
  activeContext: "context",
  targetresource: "resource",
  targetResource: "resource",
  url: "url",
  uid: "uid",
};

function pad(value: number): string {
  return String(value).padStart(3, "0");
}

// Incremental literal index: matching does not enumerate registered identities,
// and replacement text is never fed back through the index.
class LiteralIndex {
  children = new Map<string, LiteralIndex>();
  value?: string;

  add(key: string, value: string) {
    let node: LiteralIndex | undefined;
    for (let i = 0; i < key.length; i++) {
      const children: Map<string, LiteralIndex> = (node ?? this).children;
      node = children.get(key[i]);
      if (!node) children.set(key[i], node = new LiteralIndex());
    }
    (node ?? this).value ??= value;
  }

  match(text: string, start: number) {
    let children = this.children, hit;
    for (let i = start; i < text.length; i++) {
      const node = children.get(text[i]);
      if (!node) break;
      children = node.children;
      if (node.value !== undefined) hit = {end: i + 1, value: node.value};
    }
    return hit;
  }
}

function inferKindFromPath(pathname: string): string {
  const segments = pathname.split("/").filter(Boolean);
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const kind = resourceKindByPath[segments[i]];
    if (kind) return kind;
  }
  return "resource";
}

function isPlainRecord(value: JSONValue): value is { [key: string]: JSONValue } {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isProbablySensitiveKey(key: string): boolean {
  const lower = key.toLowerCase();
  return lower === "labels" ||
    lower.includes("annotation") ||
    lower.includes("selector") ||
    lower.includes("owner") ||
    lower.includes("ref") ||
    lower.includes("url") ||
    lower.includes("host") ||
    lower.includes("endpoint");
}

export class ApiSanitizer {
  private collecting = false;
  beginAliasDiscovery(): void { this.collecting = true; }
  private kinds = new Map<string, string>();

  // Offline only: discard all provisional aliases, retaining original provenance.
  // No response using these maps may have been delivered yet.
  replayAliases(): void {
    this.collecting = false;
    this.realToFake.clear(); this.fakeToReal.clear(); this.counters.clear();
    this.substitutions = new LiteralIndex();
    for (const [real, kind] of this.kinds) this.map(real, kind);
  }

  private realToFake = new Map<string, string>();
  private fakeToReal = new Map<string, string>();
  // Classification is runner-only; never return a registry key in diagnostics.
  private firstSource = new LiteralIndex();
  private substitutions = new LiteralIndex();
  private source = "other";
  private counters = new Map<string, number>();

  async handle(route: Route, backendURL: string): Promise<void> {
    const request = route.request();
    const original = new URL(request.url());
    const rewritten = new URL(backendURL);
    rewritten.pathname = original.pathname.split("/").map(part => encodeURIComponent(this.restoreForRequest(decodeURIComponent(part)))).join("/");
    for (const [key, val] of original.searchParams) rewritten.searchParams.append(key, this.restoreForRequest(val));
    const postData = request.postData();
    const restoredHeaders = this.restoreHeaders(request.headers());

    const response = await route.fetch({
      url: rewritten.toString(),
      headers: restoredHeaders,
      postData: postData ? this.restoreForRequest(postData) : undefined,
    });

    const mediaType = response.headers()["content-type"]?.split(";", 1)[0].trim().toLowerCase();
    let payload: JSONValue;
    try {
      if (mediaType !== "application/json") throw new Error();
      payload = await response.json() as JSONValue;
    } catch {
      await route.fulfill({ status: 502, contentType: "application/json", body: JSON.stringify({ error: "Expected a JSON API response" }) });
      return;
    }

    const sanitized = this.sanitizeResponse(payload, original.pathname);
    await route.fulfill({
      status: response.status(),
      contentType: "application/json",
      body: JSON.stringify(sanitized),
    });
  }

  restoreForRequest(value: string): string {
    // Replace each issued token once: originals may contain `$` or look like
    // another issued alias. Never reinterpret replacement text as a lookup.
    return value.replace(/(?<![\w-])[a-z][a-z-]*-\d{3,}(?![\w-])/g, token => this.fakeToReal.get(token) ?? token);
  }

  private restoreHeaders(headers: Record<string, string>): Record<string, string> {
    const restored: Record<string, string> = {};
    for (const [key, value] of Object.entries(headers)) {
      restored[key] = this.restoreForRequest(value);
    }
    return restored;
  }

  sanitizeText(value: string): string {
    let sanitized = "", start = 0;
    for (let i = 0; i < value.length;) {
      const hit = this.substitutions.match(value, i);
      if (!hit) { i++; continue; }
      sanitized += value.slice(start, i) + hit.value;
      start = i = hit.end;
    }
    sanitized += value.slice(start);
    sanitized = sanitized.replace(/https?:\/\/[^\s"',)]+/g, (url) => this.map(url, "url"));
    sanitized = sanitized.replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, (ip) => this.map(ip, "ip"));
    return sanitized;
  }

  isAlias(value: string): boolean { return this.fakeToReal.has(value); }

  containsOriginal(text: string): boolean {
    return this.originalSource(text) !== null;
  }

  originalSource(text: string): string | null {
    return this.originalMetadata(text)?.source ?? null;
  }

  originalMetadata(text: string, publicPrefixLength = 0) {
    const match = this.originalSpan(text, publicPrefixLength);
    return match && { source: match.source, role: match.role };
  }

  // Runner-only offsets in the folded string. Never sent to the browser or logs.
  originalSpan(text: string, publicPrefixLength = 0) {
    const folded = text.toLowerCase();
    for (let i = 0; i < folded.length; i++) {
      const hit = this.firstSource.match(folded, i);
      if (hit && hit.end > publicPrefixLength) {
        const [source,role] = hit.value.split(":");
        return {source,role,start:i,end:hit.end};
      }
    }
    return null;
  }

  sanitizeResponse(value: JSONValue, pathname: string): JSONValue {
    this.source = pathname === "/api/contexts" ? "context" : pathname === "/api/status" ? "status" :
      pathname === "/api/namespaces" ? "namespace_list" : pathname === "/api/dashboard/dataplane" ? "dataplane" :
      pathname === "/api/dashboard/signals" ? "signals" : pathname.startsWith("/api/history/") ? "history" : "other";
    return this.sanitizeValue(value, {
      pathKind: inferKindFromPath(pathname),
      parentKey: "",
      history: pathname === "/api/history/signal-trends" || pathname === "/api/history/inventory",
    });
  }

  private sanitizeValue(value: JSONValue, context: { key?: string; parentKey: string; pathKind: string; history: boolean }): JSONValue {
    if (typeof value === "string") {
      const kind = this.kindForKey(context.key || "", context.pathKind);
      const sensitive = kind !== "" || isProbablySensitiveKey(context.parentKey);
      return sensitive && value.trim() ? this.map(value, kind || "value") : this.sanitizeText(value);
    }
    if (Array.isArray(value)) {
      return value.map((item) => this.sanitizeValue(item, context));
    }
    if (!isPlainRecord(value)) {
      return value;
    }

    const objectKind = typeof value.kind === "string" ? kindByObjectKind[value.kind] : "";
    const pathKind = objectKind || context.pathKind;
    const out: Record<string, JSONValue> = {};

    for (const [rawKey, rawValue] of Object.entries(value)) {
      // In the dashboard DTO these are namespace identity lists, not public
      // vocabulary. Other endpoints also use `namespaces` for policy/enums.
      if ((this.source === "signals" || this.source === "dataplane") &&
          rawKey === "namespaces" && Array.isArray(rawValue) && rawValue.every(v => typeof v === "string")) {
        out[rawKey] = rawValue.map(v => this.map(v as string, "namespace"));
        continue;
      }
      if ((this.source === "signals" || this.source === "dataplane") && rawKey === "chartName" && typeof rawValue === "string") {
        out[rawKey] = this.map(rawValue, "helmchart");
        continue;
      }
      // TrendSeries and TrendOption both carry identities in key/label, not name.
      if (context.history && (rawKey === "key" || rawKey === "label") && typeof rawValue === "string") {
        const group = context.parentKey;
        if (group === "nodes" || group === "namespaces" || group === "severity" || group === "rules") {
          out[rawKey] = group === "nodes" ? (rawKey === "key" ? this.historyNodeKey(rawValue) : this.map(rawValue, "node"))
            : group === "namespaces" ? this.map(rawValue, "namespace") : rawValue;
          continue;
        }
      }
      const key = isProbablySensitiveKey(context.parentKey) ? this.map(rawKey, "metadata-key") : rawKey;
      const valueKind = rawKey === "name" ? pathKind : this.kindForKey(rawKey, pathKind);
      out[key] = this.sanitizeValue(rawValue, {
        key: valueKind ? rawKey : undefined,
        parentKey: rawKey,
        history: context.history,
        pathKind,
      });
    }
    return out;
  }

  private historyNodeKey(key: string): string {
    try {
      const pair: unknown = JSON.parse(key);
      if (Array.isArray(pair) && pair.length === 2 && pair.every(v => typeof v === "string")) {
        return JSON.stringify([this.map(pair[0], "node"), this.map(pair[1], "uid")]);
      }
    } catch { /* Do not expose malformed upstream keys. */ }
    return this.map(key, "node-key");
  }

  private kindForKey(key: string, pathKind: string): string {
    if (!key) return "";
    if (key === "name") return pathKind;
    return valueKindByKey[key] || valueKindByKey[key.toLowerCase()] || "";
  }

  captureRule(real: string): string {
    this.source = "history";
    return this.map(real, "rule");
  }

  captureIdentity(real: string, kind: string): string {
    this.source = "signals";
    return this.map(real, kind);
  }

  private map(real: string, kind: string): string {
    const trimmed = real.trim();
    if (!trimmed || trimmed === "-") return real;
    const existing = this.realToFake.get(real);
    if (existing) return existing;

    this.kinds.set(real, kind);
    const needle = trimmed.toLowerCase();
    const role = kind === "metadata-key" ? "metadata_key" : kind === "value" ? "metadata_value" : kind === "rule" ? "aggregate_bucket" : "actual_identity";
    this.firstSource.add(needle, this.source + ":" + role);
    // Avoid known collisions when issuing. A later DTO can introduce a name
    // equal to an already issued alias: scans must reject that ambiguity.
    let fake = "";
    for (const prefix of [kind, "example", ..."abcdefghijklmnopqrstuvwxyz"]) {
      for (let attempt = 0; attempt < 16; attempt++) {
        const next = (this.counters.get(prefix) || 0) + 1;
        this.counters.set(prefix, next);
        const candidate = `${prefix}-${pad(next)}`;
        if (!this.fakeToReal.has(candidate) && (this.collecting || !this.containsOriginal(candidate))) { fake = candidate; break; }
      }
      if (fake) break;
    }
    if (!fake) throw new Error("Alias unavailable");
    this.realToFake.set(real, fake);
    this.fakeToReal.set(fake, real);
    this.substitutions.add(real, fake);
    this.substitutions.add(encodeURIComponent(real), fake);
    return fake;
  }
}
