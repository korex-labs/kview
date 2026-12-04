import React, { useState } from "react";
import { useActiveContext } from "../../../activeContext";
import ResourceLinkChip from "../../shared/ResourceLinkChip";
import ResourceIdentityDrawer from "../../shared/ResourceIdentityDrawer";

type Props = { token: string; resource: "storageclasses" | "volumeattachments" | "nodes" | "persistentvolumes" | "persistentvolumeclaims"; name?: string; uid?: string; namespace?: string };
export default function StorageLink(props: Props) {
  const context = useActiveContext();
  if (!props.name) return <>—</>;
  if (!context || (props.resource === "persistentvolumeclaims" && !props.namespace)) return <>{props.name}</>;
  return <LinkSession key={JSON.stringify([context, props.token, props.resource, props.namespace, props.name, props.uid])} {...props} name={props.name} />;
}
function LinkSession({ token, resource, name, namespace, uid }: Props & { name: string }) {
  const [open, setOpen] = useState(false);
  return <><ResourceLinkChip label={name} onClick={e => { e.stopPropagation(); setOpen(true); }} />
    {open && <ResourceIdentityDrawer token={token} identity={{ resource, name, namespace, uid }} onClose={() => setOpen(false)} />}</>;
}
