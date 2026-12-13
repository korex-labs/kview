import { apiGetWithContext } from "./api";

export type ClusterDetails = {
  context: string;
  cluster: string;
  user: string;
  namespace: string;
  endpoint: string;
  authType: string;
  status: "reachable" | "forbidden" | "unavailable" | "unknown";
  version: string;
  checkedAt: string;
};

export async function getClusterDetails(token: string, context: string, signal: AbortSignal): Promise<ClusterDetails> {
  if (!context.trim() || !token) throw new Error("Missing cluster selection");
  const data = await apiGetWithContext<Partial<ClusterDetails>>("/api/cluster/details", token, context, { signal });
  if (data?.context !== context || typeof data.cluster !== "string" || !data.cluster.trim() ||
      typeof data.user !== "string" || typeof data.namespace !== "string" || typeof data.endpoint !== "string" ||
      typeof data.authType !== "string" || typeof data.version !== "string" || typeof data.checkedAt !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/i.test(data.checkedAt) ||
      !Number.isFinite(Date.parse(data.checkedAt)) ||
      (data.status !== "reachable" && data.status !== "forbidden" && data.status !== "unavailable" && data.status !== "unknown")) {
    throw new Error("Invalid cluster details");
  }
  const url = new URL(data.endpoint);
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("Invalid cluster endpoint");
  return {
    context, cluster: data.cluster, namespace: data.namespace, endpoint: url.origin,
    user: data.user, authType: data.authType, status: data.status, version: data.version, checkedAt: data.checkedAt,
  };
}
