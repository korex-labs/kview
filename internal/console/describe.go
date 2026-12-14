package console

import (
	"context"
	"errors"
	"fmt"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/fields"
	"k8s.io/cli-runtime/pkg/genericiooptions"
	cmdutil "k8s.io/kubectl/pkg/cmd/util"
	"sigs.k8s.io/yaml"
	"sort"
	"strings"
)

// One discovery-mapped object, including unregistered CRD kinds. Avoid typed
// describers that implicitly issue cross-namespace or subresource requests.
func describeOne(ctx context.Context, f cmdutil.Factory, args []string, streams genericiooptions.IOStreams, showEvents bool) error {
	if err := validateResources(args); err != nil {
		return err
	}
	if len(args) == 1 && !strings.Contains(args[0], "/") || len(args) == 2 && strings.ContainsAny(strings.Join(args, ""), "/,") {
		return errors.New("describe requires a single resource and name")
	}
	ns, _, err := f.ToRawKubeConfigLoader().Namespace()
	if err != nil {
		return err
	}
	info, err := f.NewBuilder().Unstructured().NamespaceParam(ns).DefaultNamespace().ResourceTypeOrNameArgs(false, args...).Do().Infos()
	if err != nil {
		return err
	}
	if len(info) != 1 {
		return errors.New("expected one object")
	}
	o, ok := info[0].Object.(*unstructured.Unstructured)
	if !ok {
		return errors.New("unexpected object representation")
	}
	if _, err = fmt.Fprintf(streams.Out, "Name: %s\nNamespace: %s\nKind: %s\nAPI Version: %s\n", o.GetName(), o.GetNamespace(), o.GetKind(), o.GetAPIVersion()); err != nil {
		return err
	}
	// Show fields that distinguish the resource without duplicating its header.
	for _, k := range []string{"managedFields", "name", "namespace"} {
		unstructured.RemoveNestedField(o.Object, "metadata", k)
	}
	delete(o.Object, "apiVersion")
	delete(o.Object, "kind")
	if o.GetAnnotations() != nil {
		a := o.GetAnnotations()
		delete(a, "kubectl.kubernetes.io/last-applied-configuration")
		o.SetAnnotations(a)
	}
	if info[0].Mapping.GroupVersionKind.Group == "" && info[0].Mapping.GroupVersionKind.Kind == "Secret" {
		data, _, _ := unstructured.NestedMap(o.Object, "data")
		for k := range data {
			data[k] = "<redacted>"
		}
		o.Object["data"] = data
		delete(o.Object, "stringData")
	}
	// Keep the viewer contract: exactly four header lines, one YAML body,
	// then the optional Events section. Do not lose unrecognized Pod fields.
	if info[0].Mapping.GroupVersionKind == corev1.SchemeGroupVersion.WithKind("Pod") {
		diagnostics, err := podDiagnostics(o.Object)
		if err != nil {
			return err
		}
		o.Object["Diagnostics"] = diagnostics
	}
	body, err := yaml.Marshal(o.Object)
	if err != nil {
		return err
	}
	if _, err = streams.Out.Write(body); err != nil {
		return err
	}
	if !showEvents || info[0].Namespace == "" {
		return nil
	}
	client, err := f.KubernetesClientSet()
	if err != nil {
		return err
	}
	selector := fields.Set{"involvedObject.name": info[0].Name, "involvedObject.kind": info[0].Mapping.GroupVersionKind.Kind}
	if uid := o.GetUID(); uid != "" {
		selector["involvedObject.uid"] = string(uid)
	}
	events, err := client.CoreV1().Events(info[0].Namespace).List(ctx, metav1.ListOptions{FieldSelector: selector.String(), Limit: 100})
	if err != nil {
		return err
	}
	_, err = fmt.Fprintln(streams.Out, "Events:")
	if err != nil {
		return err
	}
	if len(events.Items) == 0 {
		_, err = fmt.Fprintln(streams.Out, "  <none>")
		return err
	}
	sort.SliceStable(events.Items, func(i, j int) bool {
		return events.Items[i].CreationTimestamp.Before(&events.Items[j].CreationTimestamp)
	})
	for _, e := range events.Items {
		if _, err = fmt.Fprintf(streams.Out, "  %s  %s  %s\n", e.Type, e.Reason, e.Message); err != nil {
			return err
		}
	}
	if events.Continue != "" {
		_, err = fmt.Fprintln(streams.Out, "  (more events omitted)")
	}
	return err
}
