import { apiGet } from "../api";
import type { ApiItemResponse, ApiListResponse, DashboardSignalItem } from "../types/api";

export type ResourceWarningEvent = {
  type: string;
  reason: string;
  message: string;
  count: number;
  firstSeen: number;
  lastSeen: number;
};

export type DetailResponseWithSignals<TDetails> = ApiItemResponse<TDetails> & {
  detailSignals?: DashboardSignalItem[];
};

type ApiGetFn = typeof apiGet;

export type NamespacedResourceDetailFetchResult<TDetails> = {
  item: TDetails | null;
  detailSignals: DashboardSignalItem[];
  warningEvents: ResourceWarningEvent[];
};

export type ClusterResourceDetailFetchResult<TDetails> = NamespacedResourceDetailFetchResult<TDetails>;

export async function fetchNamespacedResourceDetailWithWarnings<TDetails>({
  token,
  namespace,
  resource,
  name,
  contextName,
  signal,
  apiGetFn = apiGet,
}: {
  token: string;
  namespace: string;
  resource: string;
  name: string;
  contextName?: string;
  signal?: AbortSignal;
  apiGetFn?: ApiGetFn;
}): Promise<NamespacedResourceDetailFetchResult<TDetails>> {
  const ns = encodeURIComponent(namespace);
  const encodedName = encodeURIComponent(name);
  const basePath = `/api/namespaces/${ns}/${resource}/${encodedName}`;
  const options = {
    signal,
    ...(contextName !== undefined ? {
      headers: contextName ? { "X-Kview-Context": contextName } : undefined,
      useDefaultContext: false,
    } : {}),
  };

  const [detail, events] = await Promise.all([
    apiGetFn<DetailResponseWithSignals<TDetails>>(basePath, token, options),
    apiGetFn<ApiListResponse<ResourceWarningEvent>>(`${basePath}/events?limit=5&type=Warning`, token, options),
  ]);

  return {
    item: detail?.item ?? null,
    detailSignals: Array.isArray(detail?.detailSignals) ? detail.detailSignals : [],
    warningEvents: events?.items || [],
  };
}

export async function fetchClusterResourceDetailWithWarnings<TDetails>({
  token,
  resource,
  name,
  contextName,
  signal,
  apiGetFn = apiGet,
}: {
  token: string;
  resource: string;
  name: string;
  contextName?: string;
  signal?: AbortSignal;
  apiGetFn?: ApiGetFn;
}): Promise<ClusterResourceDetailFetchResult<TDetails>> {
  const encodedName = encodeURIComponent(name);
  const basePath = `/api/${resource}/${encodedName}`;
  const options = { signal, ...(contextName !== undefined ? {
    headers: contextName ? { "X-Kview-Context": contextName } : undefined, useDefaultContext: false,
  } : {}) };

  const [detail, events] = await Promise.all([
    apiGetFn<DetailResponseWithSignals<TDetails>>(basePath, token, options),
    apiGetFn<ApiListResponse<ResourceWarningEvent>>(`${basePath}/events?limit=5&type=Warning`, token, options),
  ]);

  return {
    item: detail?.item ?? null,
    detailSignals: Array.isArray(detail?.detailSignals) ? detail.detailSignals : [],
    warningEvents: events?.items || [],
  };
}
