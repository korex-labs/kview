package console

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/strategicpatch"
	appsclient "k8s.io/client-go/kubernetes/typed/apps/v1"
	deploymentutil "k8s.io/kubectl/pkg/util/deployment"
	"maps"
	"sigs.k8s.io/yaml"
	"slices"
)

// Deployments retain templates in owned ReplicaSets; the other two controllers
// retain strategic merge patches. Never substitute the live template for history.
func observeHistory(ctx context.Context, apps appsclient.AppsV1Interface, resource, namespace, name string, revision int64, output string, out io.Writer) error {
	causes := map[int64]string{}
	var template *corev1.PodTemplateSpec
	var historical any
	switch resource {
	case "deployments":
		d, err := apps.Deployments(namespace).Get(ctx, name, metav1.GetOptions{})
		if err != nil {
			return err
		}
		_, old, current, err := deploymentutil.GetAllReplicaSets(d, apps)
		if err != nil {
			return err
		}
		if current != nil {
			old = append(old, current)
		}
		for _, rs := range old {
			n, err := deploymentutil.Revision(rs)
			if err != nil || n <= 0 {
				continue
			}
			causes[n] = rs.Annotations["kubernetes.io/change-cause"]
			if n == revision {
				template = &rs.Spec.Template
				rs.APIVersion, rs.Kind = "apps/v1", "ReplicaSet"
				historical = rs
			}
		}
	case "daemonsets", "statefulsets":
		var owner metav1.Object
		var sel *metav1.LabelSelector
		if resource == "daemonsets" {
			d, err := apps.DaemonSets(namespace).Get(ctx, name, metav1.GetOptions{})
			if err != nil {
				return err
			}
			d.APIVersion, d.Kind = "apps/v1", "DaemonSet"
			owner, sel = d, d.Spec.Selector
		} else {
			d, err := apps.StatefulSets(namespace).Get(ctx, name, metav1.GetOptions{})
			if err != nil {
				return err
			}
			d.APIVersion, d.Kind = "apps/v1", "StatefulSet"
			owner, sel = d, d.Spec.Selector
		}
		selector, err := metav1.LabelSelectorAsSelector(sel)
		if err != nil {
			return err
		}
		items, err := apps.ControllerRevisions(namespace).List(ctx, metav1.ListOptions{LabelSelector: selector.String()})
		if err != nil {
			return err
		}
		for _, h := range items.Items {
			if !metav1.IsControlledBy(&h, owner) {
				continue
			}
			causes[h.Revision] = h.Annotations["kubernetes.io/change-cause"]
			if revision > 0 && revision == h.Revision {
				live, err := json.Marshal(owner)
				if err != nil {
					return err
				}
				merged, err := strategicpatch.StrategicMergePatch(live, h.Data.Raw, owner)
				if err != nil {
					return err
				}
				var result struct {
					Spec struct{ Template corev1.PodTemplateSpec }
				}
				if err = json.Unmarshal(merged, &result); err != nil {
					return err
				}
				template = &result.Spec.Template
				historical = json.RawMessage(merged)
			}
		}
	default:
		return fmt.Errorf("unsupported history resource %s", resource)
	}
	if revision > 0 {
		if template == nil {
			return fmt.Errorf("revision %d not found", revision)
		}
		// Like kubectl GetHistory, print the owned ReplicaSet or the
		// controller reconstructed from its historical strategic patch.
		if output == "json" {
			encoder := json.NewEncoder(out)
			encoder.SetIndent("", "  ")
			return encoder.Encode(historical)
		}
		if output == "yaml" {
			body, err := yaml.Marshal(historical)
			if err != nil {
				return err
			}
			_, err = out.Write(body)
			return err
		}
		body, err := yaml.Marshal(template)
		if err != nil {
			return err
		}
		_, err = fmt.Fprintf(out, "%s.apps/%s revision #%d\nPod Template:\n%s", resource, name, revision, body)
		return err
	}
	if len(causes) == 0 {
		_, err := fmt.Fprintln(out, "No rollout history found.")
		return err
	}
	if _, err := fmt.Fprintf(out, "%s.apps/%s\nREVISION\tCHANGE-CAUSE\n", resource, name); err != nil {
		return err
	}
	for _, n := range slices.Sorted(maps.Keys(causes)) {
		cause := causes[n]
		if cause == "" {
			cause = "<none>"
		}
		if _, err := fmt.Fprintf(out, "%d\t%s\n", n, cause); err != nil {
			return err
		}
	}
	return nil
}
