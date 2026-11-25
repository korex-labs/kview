import { apiGetWithContext, toApiError } from "../../../api";

export const kinds = {
  ingressclasses: "IngressClass", priorityclasses: "PriorityClass", apiservices: "APIService",
  validatingwebhookconfigurations: "ValidatingWebhookConfiguration", mutatingwebhookconfigurations: "MutatingWebhookConfiguration",
} as const;
export type InspectionResource = keyof typeof kinds;
export type ClassResource = "ingressclasses" | "priorityclasses";
export type ControlResource = Exclude<InspectionResource, ClassResource>;
type ServiceRef = { namespace: string; name: string; port?: number; path?: string };
export type Webhook = { name: string; failurePolicy: string | null; destination: { type: string; serviceRef?: ServiceRef; url?: string };
  rules: { operations: string[]; apiGroups: string[]; apiVersions: string[]; resources: string[]; scope?: string }[] };
export type InspectionItem = {
  name: string; uid: string; controller?: string; isDefault?: boolean;
  parametersRef?: { apiGroup?: string; kind: string; name: string; scope?: string; namespace?: string } | null;
  value?: number; preemptionPolicy?: string | null; globalDefault?: boolean; description?: string;
  group?: string; version?: string; available?: string | null; local?: boolean; serviceRef?: ServiceRef | null;
  conditions?: { type: string; status: string; reason?: string; message?: string }[];
  webhookCount?: number; webhooks?: Webhook[];
};
export function serviceDestination(ref?: ServiceRef | null) {
  return ref ? `${ref.namespace}/${ref.name}${ref.port == null ? "" : `:${ref.port}`}${ref.path || ""}` : "Unknown";
}
export function route(item: InspectionItem) {
  return item.local === true ? "Local" : item.local === false ? serviceDestination(item.serviceRef) : "Unknown";
}
export function inspectionError(error: unknown) {
  const { status, message } = toApiError(error);
  if (status === 403) return "Access denied by Kubernetes.";
  if (status === 404) return "The resource or its API was not found.";
  return message || "Inspection unavailable.";
}
export async function listInspection(resource: ControlResource, token: string, context: string, signal?: AbortSignal) {
  if (!context) throw new Error("Select a context first.");
  const result = await apiGetWithContext<{ active: string; items: InspectionItem[] }>(`/api/${resource}`, token, context, { signal });
  if (result?.active !== context || !Array.isArray(result.items)) throw new Error("Inspection list unavailable for this context.");
  return result.items;
}
export async function readInspection(resource: InspectionResource, name: string, uid: string | undefined, token: string, context: string, signal: AbortSignal) {
  const result = await apiGetWithContext<{ active: string; item: InspectionItem }>(`/api/${resource}/${encodeURIComponent(name)}`, token, context, { signal });
  if (result?.active !== context || result.item?.name !== name) throw new Error("Inspection unavailable for this resource or context.");
  if (uid && result.item.uid !== uid) throw new Error("This resource was replaced. Reopen it from the list.");
  return result.item;
}
