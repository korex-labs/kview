// This route returns discovery names only, never Kubernetes objects. Do not
// use the ambient application context: a terminal keeps its creation context.
export async function localObjectNames(context: string, namespace: string, resource: string, token: string, signal: AbortSignal): Promise<string[]> {
  const response = await fetch("/api/console/names", {
    method: "POST", cache: "no-store", signal,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "X-Kview-Context": context },
    body: JSON.stringify({ namespace, resource }),
  });
  if (!response.ok) throw new Error("Name completion unavailable");
  const { names } = await response.json();
  if (!Array.isArray(names) || names.length > 100) throw new Error("Invalid name list");
  return names.filter((s): s is string => typeof s === "string" && s.length <= 253 && /^[a-z0-9][a-z0-9.-]*$/.test(s));
}

export async function localResourceCatalog(context: string, token: string, signal: AbortSignal): Promise<string[]> {
  const response = await fetch("/api/console/resources", {
    cache: "no-store", signal,
    headers: { Authorization: `Bearer ${token}`, "X-Kview-Context": context },
  });
  if (!response.ok) throw new Error(`Discovery failed (HTTP ${response.status})`);
  const { resources } = await response.json();
  if (!Array.isArray(resources)) throw new Error("Invalid resource catalog");
  return [...new Set(resources.filter((s): s is string => typeof s === "string" && s.length <= 512 && /^[a-z0-9][a-z0-9.-]*$/.test(s)))];
}
