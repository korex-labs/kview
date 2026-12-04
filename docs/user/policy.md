# Policy

Policy views cover Network Policies, ResourceQuotas, LimitRanges, and Pod Disruption Budgets.

## What This View Is For

Use Policy views to inspect namespace traffic rules, quota usage, and default
resource constraints that can affect scheduling, startup, or connectivity.

## Network Policies

NetworkPolicy views are namespaced. They show selected pods, policy types,
ingress and egress rule counts, rule peers, rule ports, events, metadata, and
YAML. The drawer includes delete and YAML apply actions when permissions allow.
The namespace in the drawer links back to the Namespace detail view.

## ResourceQuotas

ResourceQuota views are namespaced. They show quota keys, used and hard values,
highest usage, gauges for quota entries that report ratios, events, metadata,
and YAML. The drawer includes delete and YAML apply actions when permissions
allow. Namespace capacity summaries and ResourceQuota signals can open the
matching ResourceQuota drawer directly.

## LimitRanges

LimitRange views are namespaced. They show limit item types plus configured
min, max, default, default request, and max limit ratio values, events,
metadata, and YAML. The drawer includes delete and YAML apply actions when
permissions allow. Namespace capacity summaries can open the matching
LimitRange drawer directly.

## Pod Disruption Budgets

Open **Policy → Pod Disruption Budgets** in the namespace you want to inspect.
Select a row to compare **Min available** or **Max unavailable** with the
controller’s **Current healthy**, **Desired healthy**, and **Expected Pods**.
**Disruptions allowed** is the reported allowance for voluntary evictions.
Zero alone does not mean there is an outage or that anyone attempted a drain.
Check **Reported status** before relying on the counts: **Stale** means the
observed generation differs from the budget’s generation; **Not yet verified**
means a generation is missing or has not yet been observed.

Select the namespace chip in the list or budget details to open its Namespace drawer.
To check one Pod, open its **Overview** to see matching budgets in the **Disruption budgets** panel.
Select a matching budget to inspect it; close the budget to return to the Pod.
The panel uses the loaded Pod labels and reuses the namespace budget list for up to 30 seconds within the same context and session. It does not poll. Use **Retry** if the lookup fails. In `policy/v1`, an absent selector selects no
Pods; an empty selector selects all Pods in the budget’s namespace. Label and
expression requirements must all match. An access error means the lookup could
not be completed, not that the Pod has no applicable budget.

## Common Workflows

- Use Network Policies when traffic works in one namespace but not another.
- Use ResourceQuotas when pods fail to schedule or create due to namespace
  capacity limits.
- Use LimitRanges when workloads inherit unexpected default requests or limits.
- Check YAML when selector or rule summaries do not explain behavior.
- Use Namespace inventory and capacity links to move between namespace context
  and the exact Policy resource.

## Permission And Data Notes

Selected pod counts are best-effort and require pod list access in the
namespace. If pod reads are denied, the policy object is still shown without
selector match counts.

## Related Settings

- **Dataplane**
- **Resource Tags**
- **Actions And Safety**
