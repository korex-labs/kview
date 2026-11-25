import { apiGetWithContext, toApiError } from "../../../api";

export type StorageResource = "storageclasses" | "volumeattachments";
export type StorageItem = {
  name: string; uid?: string; provisioner?: string; isDefault?: boolean;
  volumeBindingMode?: string | null; reclaimPolicy?: string | null; allowVolumeExpansion?: boolean | null;
  attacher?: string; nodeName?: string; persistentVolumeName?: string;
  attached?: boolean; attachError?: string; detachError?: string;
};

export function storageError(error: unknown): string {
  const { status, message } = toApiError(error);
  if (status === 403) return "Access denied by Kubernetes.";
  if (status === 404) return "The resource or its API was not found.";
  return message || "Unable to read storage information.";
}

export async function listStorage(resource: StorageResource, token: string, context: string, signal?: AbortSignal, pv?: string) {
  if (!context) throw new Error("Select a context first.");
  const path = `/api/${resource}${pv === undefined ? "" : `?pv=${encodeURIComponent(pv)}`}`;
  const response = await apiGetWithContext<{ items: StorageItem[] }>(path, token, context, { signal });
  if (!Array.isArray(response?.items)) throw new Error("Storage list unavailable.");
  return response.items;
}
