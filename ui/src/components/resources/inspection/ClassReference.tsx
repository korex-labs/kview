import React, { lazy, Suspense, useState } from "react";
import { useActiveContext } from "../../../activeContext";
import ResourceLinkChip from "../../shared/ResourceLinkChip";
import type { ClassResource } from "./inspectionApi";

const InspectionDrawer = lazy(() => import("./InspectionDrawer"));
type Props = { token: string; resource: ClassResource; name?: string };
export default function ClassReference(props: Props) {
  const context = useActiveContext();
  if (!props.name) return <>—</>;
  if (!context) return <>{props.name}</>;
  return <ReferenceSession key={JSON.stringify([context, props.token, props.resource, props.name])} {...props} name={props.name} />;
}
function ReferenceSession({ name, token, resource }: Props & { name: string }) {
  const [open, setOpen] = useState(false);
  return <><ResourceLinkChip label={name} onClick={event => { event.stopPropagation(); setOpen(true); }} />
    {open && <Suspense fallback={null}><InspectionDrawer open token={token} resource={resource} name={name} onClose={() => setOpen(false)} /></Suspense>}</>;
}
