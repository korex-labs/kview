import { AppButton } from "../../shared/AppActions";
import React, { useEffect, useState } from "react";
import { Box, CircularProgress, Tab, Tabs } from "@mui/material";
import { apiGetWithContext } from "../../../api";
import { useActiveContext } from "../../../activeContext";
import RightDrawer from "../../layout/RightDrawer";
import ResourceDrawerShell from "../../shared/ResourceDrawerShell";
import KeyValueTable from "../../shared/KeyValueTable";
import ErrorState from "../../shared/ErrorState";
import StorageLink from "./StorageLink";
import { storageError, type StorageItem, type StorageResource } from "./storageApi";

type Props = { token: string; open: boolean; resource: StorageResource; name: string; uid?: string; onClose: () => void };
const yesNo = (value?: boolean | null) => value == null ? "—" : value ? "Yes" : "No";
export default function StorageDrawer(props: Props) {
  const context = useActiveContext();
  if (!props.open) return null;
  return <Session key={JSON.stringify([context, props.token, props.resource, props.name, props.uid])} {...props} context={context} />;
}
function Session({ token, resource, name, uid, context, onClose }: Props & { context: string }) {
  const [item, setItem] = useState<StorageItem | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!context) return;
    const controller = new AbortController();
    apiGetWithContext<{ item: StorageItem }>(`/api/${resource}/${encodeURIComponent(name)}`, token, context, { signal: controller.signal })
      .then(result => {
        if (controller.signal.aborted) return;
        if (!result?.item || result.item.name !== name) throw new Error("Storage detail unavailable.");
        if (uid && result.item.uid !== uid) throw new Error("This resource was replaced. Reopen it from the list.");
        setItem(result.item);
      }).catch(e => { if (!controller.signal.aborted) setError(storageError(e)); });
    return () => controller.abort();
  }, [context, token, name, uid, resource, retry]);
  const isClass = resource === "storageclasses";
  return <RightDrawer open onClose={onClose}><ResourceDrawerShell resourceIcon="storage" token={token}
    title={`${isClass ? "StorageClass" : "VolumeAttachment"}: ${name}`} resourceIdentity={{ resource, name, uid: item?.uid }} onClose={onClose}>
    <>
    <Tabs value={0}><Tab label="Overview" data-keyboard-action-id="drawer.tab.overview" /></Tabs>
    <Box>{!context || error ? <><ErrorState message={error || "Select a context first."} />{context && <AppButton onClick={() => { setError(""); setRetry(n => n + 1); }}>Retry</AppButton>}</> : !item ? <CircularProgress size={24} /> :
      <KeyValueTable columns={2} rows={isClass ? [
        { label: "Provisioner", value: item.provisioner }, { label: "Default", value: yesNo(item.isDefault) },
        { label: "Binding mode", value: item.volumeBindingMode }, { label: "Reclaim policy", value: item.reclaimPolicy },
        { label: "Allow volume expansion", value: yesNo(item.allowVolumeExpansion) },
      ] : [
        { label: "Attacher", value: item.attacher }, { label: "Attached", value: yesNo(item.attached) },
        { label: "Node", value: <StorageLink token={token} name={item.nodeName} resource="nodes" /> },
        { label: "Persistent Volume", value: <StorageLink token={token} name={item.persistentVolumeName} resource="persistentvolumes" /> },
        { label: "Attach error", value: item.attachError, valueSx: { whiteSpace: "pre-wrap", overflowWrap: "anywhere" } },
        { label: "Detach error", value: item.detachError, valueSx: { whiteSpace: "pre-wrap", overflowWrap: "anywhere" } },
      ]} />}</Box>
    </>
  </ResourceDrawerShell></RightDrawer>;
}
