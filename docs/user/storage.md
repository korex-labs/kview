# Storage

Under **Storage**, inspect claims, volumes, storage classes, and volume attachments.

## What This View Is For

Use Storage views to inspect binding state, storage class, capacity, related
workloads, and low-confidence unused-resource signals.

## Persistent Volume Claims

PVC views are namespaced. They show claim phase, requested capacity, storage
class, bound volume, age, events, metadata, YAML, and related workload usage
when visible.

## Persistent Volumes

PV views are cluster-scoped. They show phase, capacity, storage class, reclaim
policy, claim reference, events, metadata, and YAML.

## Storage Classes

Open **Storage Classes** to see the provisioner, default-class flag, binding
mode, reclaim policy, and whether expansion is allowed. A dash in the drawer
means the field was not reported. `WaitForFirstConsumer` means provisioning or
binding can wait for a consuming Pod to be scheduled; a pending claim alone
is not evidence of a provisioning failure.

## Volume Attachments

Open **Volume Attachments** to inspect the attacher, target Node, referenced PV
(if any), and attached state. Open the attachment to read **Attach error** or
**Detach error**. These fields show the driver’s reported message when available;
long messages may be shortened. Driver messages are not fetched for list rows. Select the Node
or PV name to inspect it. An attached volume is not proof of a successful Pod
mount. Some drivers do not create VolumeAttachments.

## Common Workflows

- Open **Pod → Resources → Volumes** and select the PVC in the **Source** column. In
  the claim's **Metadata**, select **Bound PV** or **Storage Class**. The PV's
  **Spec** and **Metadata** also link to its storage class when specified.
- In a PV's **Overview**, choose **Check volume attachments** to look up only
  attachments for that PV. The lookup does not run when browsing claim or PV
  rows. Close each linked drawer to return to the previous object and tab.

- Start from Dashboard PVC signals when looking for potentially unused storage.
- Open a PVC and inspect related workloads before deleting anything.
- Check events and YAML when a claim is pending or a volume is released.
- Use tags for local investigation state.

## Permission And Data Notes

Storage Classes and Volume Attachments are cluster-scoped, read-only views.
An empty lookup means no matching attachment was reported; an access error or
unavailable API means kview could not check. Neither result establishes that
storage has failed.

Unused-storage signals are intentionally low confidence. Confirm workload
usage, claim state, events, and ownership before taking destructive action.

## Related Settings

- **Dashboard And Signals**
- **Resource Tags**
- **Dataplane**
