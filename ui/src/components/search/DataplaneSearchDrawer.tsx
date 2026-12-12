import type { ApiDataplaneSearchItem } from "../../types/api";
import React, { lazy, Suspense } from "react";
import ResourceIdentityDrawer from "../shared/ResourceIdentityDrawer";
import { ActiveContextProvider } from "../../activeContext";
import { searchResultMapIdentity, type ResourceDrawerDestination } from "./searchNavigation";

const HelmReleaseDrawer = lazy(() => import("../resources/helm/HelmReleaseDrawer"));
const NamespaceDrawer = lazy(() => import("../resources/namespaces/NamespaceDrawer"));

type Props = {
  token: string;
  destination?: ResourceDrawerDestination;
  item: ApiDataplaneSearchItem | null;
  onClose: () => void;
  onNavigate?: (section: string, namespace: string) => void;
};

/** Search adapter around the shared canonical-resource drawer dispatcher. */
export default function DataplaneSearchDrawer({ token, item, onClose, onNavigate, destination = "details" }: Props) {
  const open = Boolean(item);
  const namespace = item?.namespace || "";
  const name = item?.name || null;

  // A search result can open before the shell finishes switching contexts.
  if (item?.kind === "pods" && destination === "details") {
    if (!item.cluster?.trim()) return null;
    return <ActiveContextProvider value={item.cluster}>
      <ResourceIdentityDrawer key={JSON.stringify([item.cluster, namespace, name])} token={token}
        identity={{ resource: item.kind, namespace, name: item.name }} open={open} onClose={onClose} />
    </ActiveContextProvider>;
  }

  if (destination === "resource-map" && item) {
    const identity = searchResultMapIdentity(item);
    if (!identity) return null;
    return <ActiveContextProvider value={item.cluster}>
      <ResourceIdentityDrawer key={`${item.cluster}|${item.kind}|${namespace}|${name}`} token={token} identity={identity} open={open} onClose={onClose} destination="resource-map" />
    </ActiveContextProvider>;
  }

  // Preserve search-specific navigation and virtual Helm behavior. Helm rows are
  // intentionally not passed to the Kubernetes Resource Map identity registry.
  if (item?.kind === "namespaces") {
    return <Suspense fallback={null}><NamespaceDrawer open={open} onClose={onClose} token={token} namespaceName={name} onNavigate={onNavigate} /></Suspense>;
  }
  if (item?.kind === "helmreleases") {
    return <Suspense fallback={null}><HelmReleaseDrawer open={open} onClose={onClose} token={token} namespace={namespace} releaseName={name} /></Suspense>;
  }

  return (
    <ResourceIdentityDrawer
      token={token}
      identity={item ? { resource: item.kind, namespace, name: item.name } : null}
      open={open}
      onClose={onClose}
    />
  );
}
