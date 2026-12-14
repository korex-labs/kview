import { AppButton } from "../../shared/AppActions";
import React, { useEffect, useRef, useState } from "react";
import { Box, Typography } from "@mui/material";
import { useActiveContext } from "../../../activeContext";
import StorageLink from "./StorageLink";
import { listStorage, storageError, type StorageItem } from "./storageApi";

type Props = { token: string; pv: string };
export default function AttachmentLookup(props: Props) {
  const context = useActiveContext();
  return <Lookup key={JSON.stringify([context, props.token, props.pv])} {...props} context={context} />;
}
function Lookup({ context, token, pv }: Props & { context: string }) {
  const [items, setItems] = useState<StorageItem[] | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => { request.current?.abort(); }, []);
  async function load() {
    if (!context || !pv || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setLoading(true); setError(""); setItems(null);
    try {
      const result = await listStorage("volumeattachments", token, context, controller.signal, pv);
      if (result.some(item => item.persistentVolumeName !== pv)) throw new Error("Attachment lookup returned a different PV.");
      if (!controller.signal.aborted) setItems(result);
    } catch (e) {
      if (!controller.signal.aborted) setError(storageError(e));
    } finally {
      if (!controller.signal.aborted) { request.current = null; setLoading(false); }
    }
  }
  return <Box><AppButton disabled={loading || !context} onClick={load}>{loading ? "Checking attachments…" : "Check volume attachments"}</AppButton>
    {error && <Typography role="alert">{error}</Typography>}
    {items?.length === 0 && <Typography>No VolumeAttachments reported for this PV.</Typography>}
    {items?.map(item => <StorageLink key={item.name} resource="volumeattachments" name={item.name} uid={item.uid} token={token} />)}
  </Box>;
}
