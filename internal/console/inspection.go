package console

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"

	"github.com/spf13/cobra"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/cli-runtime/pkg/genericiooptions"
	cmdutil "k8s.io/kubectl/pkg/cmd/util"
	"k8s.io/kubectl/pkg/explain"
	"k8s.io/kubectl/pkg/metricsutil"
	metrics "k8s.io/metrics/pkg/apis/metrics"
	beta "k8s.io/metrics/pkg/apis/metrics/v1beta1"
	metricsclient "k8s.io/metrics/pkg/client/clientset/versioned"
)

const serviceSelector = "kubernetes.io/cluster-service=true"

type schemaRouteKey struct{}

func (s *requestScope) isInspection() bool {
	switch s.command {
	case "pod", "node", "cluster-info", "explain":
		return true
	}
	return false
}

// Inspection commands bypass generic resource authorization: top node alone
// may also read ordinary nodes for the usage denominators.
func (s *requestScope) checkInspection(r *http.Request, path string) scopeError {
	if s.discoveryRequests.Add(1) > 64 {
		return discoveryLimit
	}
	q, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		return wrongQuery
	}
	q.Del("timeout")
	if s.command == "cluster-info" {
		if path != "api/v1/namespaces/"+s.namespace+"/services" {
			return wrongPath
		}
		if len(q) != 1 || !slices.Equal(q["labelSelector"], []string{serviceSelector}) {
			return wrongQuery
		}
		return ""
	}
	p := strings.Split(path, "/")
	for _, v := range p {
		if !validPart(v) {
			return wrongPath
		}
	}
	if s.command == "explain" && (path == "api" || path == "apis" || path == "api/v1" || len(p) == 3 && p[0] == "apis") {
		if len(q) != 0 {
			return wrongQuery
		}
		return ""
	}
	if s.command == "explain" {
		route, _ := r.Context().Value(schemaRouteKey{}).(string)
		validSchema := path == "openapi/v3/api/v1" || len(p) == 5 && strings.Join(p[:3], "/") == "openapi/v3/apis"
		if path != route || !validSchema {
			return wrongPath
		}
		if len(q) != 0 {
			return wrongQuery
		}
		return ""
	}
	if s.command == "node" && len(p) >= 3 && p[0] == "api" && p[1] == "v1" {
		p = p[2:]
	} else if len(p) >= 4 && p[0] == "apis" && p[1] == "metrics.k8s.io" && p[2] == "v1beta1" {
		p = p[3:]
	} else {
		return wrongPath
	}
	if s.command == "pod" {
		if len(p) >= 3 && p[0] == "namespaces" && p[1] == s.namespace {
			p = p[2:]
		} else if !s.allNamespaces || len(p) != 1 {
			return wrongPath
		}
	}
	if len(p) > 2 || p[0] != s.command+"s" {
		return wrongPath
	}
	for k := range q {
		if len(p) != 1 || k != "labelSelector" {
			return wrongQuery
		}
	}
	return ""
}

func addInspectionCommands(root *cobra.Command, f *cmdutil.Factory, streams genericiooptions.IOStreams) {
	tc := &cobra.Command{Use: "top", Short: "Show pod or node CPU and memory usage"}
	tc.AddCommand(topInspection("pod", f, streams), topInspection("node", f, streams))
	ci := &cobra.Command{Use: "cluster-info", Short: "Show the control plane and cluster services in the selected namespace (names only)", Args: cobra.NoArgs, RunE: func(c *cobra.Command, _ []string) error {
		ns, _, err := (*f).ToRawKubeConfigLoader().Namespace()
		if err != nil {
			return err
		}
		client, err := (*f).KubernetesClientSet()
		if err != nil {
			return err
		}
		cfg, err := (*f).ToRESTConfig()
		if err != nil {
			return err
		}
		services, err := client.CoreV1().Services(ns).List(c.Context(), metav1.ListOptions{LabelSelector: serviceSelector})
		if err != nil {
			return err
		}
		if _, err = fmt.Fprintln(streams.Out, "Kubernetes control plane:", cfg.Host); err != nil {
			return err
		}
		for _, svc := range services.Items {
			if _, err = fmt.Fprintf(streams.Out, "Cluster service: %s/%s\n", ns, svc.Name); err != nil {
				return err
			}
		}
		return nil
	}}
	var apiVersion string
	ec := &cobra.Command{Use: "explain RESOURCE[.FIELD...]", Short: "Show a field's description and immediate fields from the served OpenAPI v3 schema", Args: cobra.ExactArgs(1), RunE: func(c *cobra.Command, args []string) error {
		return explainField(c.Context(), *f, args[0], apiVersion, streams)
	}}
	ec.Flags().StringVar(&apiVersion, "api-version", "", "Select a served API version, e.g. apps/v1")
	root.AddCommand(tc, ci, ec)
}

// Use the typed Metrics API and kubectl's printer without importing its CLI
// completion layer (which also pulls in exec/history and filesystem helpers).
func topInspection(kind string, f *cmdutil.Factory, streams genericiooptions.IOStreams) *cobra.Command {
	var all, containers, hide, capacity bool
	var sortBy, selector string
	c := &cobra.Command{Use: kind + " [NAME]", Short: "Show " + kind + " usage (metrics.k8s.io/v1beta1)", Aliases: []string{kind + "s"}, Args: cobra.MaximumNArgs(1), RunE: func(c *cobra.Command, args []string) error {
		name := ""
		if len(args) == 1 {
			name = args[0]
			if !validPart(name) || all || selector != "" {
				return errors.New("expected a single name without -A or selector")
			}
		}
		if sortBy != "" && sortBy != "cpu" && sortBy != "memory" {
			return errors.New("--sort-by accepts cpu or memory")
		}
		ctx := c.Context()
		cfg, err := (*f).ToRESTConfig()
		if err != nil {
			return err
		}
		client, err := metricsclient.NewForConfig(cfg)
		if err != nil {
			return err
		}
		api := client.MetricsV1beta1()
		printer := metricsutil.NewTopCmdPrinter(streams.Out, false)
		opts := metav1.ListOptions{LabelSelector: selector}
		if kind == "pod" {
			ns, _, err := (*f).ToRawKubeConfigLoader().Namespace()
			if err != nil {
				return err
			}
			if all {
				ns = ""
			}
			pods := api.PodMetricses(ns)
			list := &beta.PodMetricsList{}
			if name == "" {
				list, err = pods.List(ctx, opts)
			} else {
				var m *beta.PodMetrics
				m, err = pods.Get(ctx, name, metav1.GetOptions{})
				if err == nil {
					list.Items = []beta.PodMetrics{*m}
				}
			}
			if err != nil {
				return err
			}
			if len(list.Items) == 0 {
				return errors.New("no pod metrics returned")
			}
			var items metrics.PodMetricsList
			if err = beta.Convert_v1beta1_PodMetricsList_To_metrics_PodMetricsList(list, &items, nil); err != nil {
				return err
			}
			return printer.PrintPodMetrics(items.Items, containers, all, hide, sortBy, false)
		}
		nodes := api.NodeMetricses()
		list := &beta.NodeMetricsList{}
		if name == "" {
			list, err = nodes.List(ctx, opts)
		} else {
			var m *beta.NodeMetrics
			m, err = nodes.Get(ctx, name, metav1.GetOptions{})
			if err == nil {
				list.Items = []beta.NodeMetrics{*m}
			}
		}
		if err != nil {
			return err
		}
		if len(list.Items) == 0 {
			return errors.New("no node metrics returned")
		}
		var items metrics.NodeMetricsList
		if err = beta.Convert_v1beta1_NodeMetricsList_To_metrics_NodeMetricsList(list, &items, nil); err != nil {
			return err
		}
		k, err := (*f).KubernetesClientSet()
		if err != nil {
			return err
		}
		var core []corev1.Node
		if name == "" {
			l, err := k.CoreV1().Nodes().List(ctx, opts)
			if err != nil {
				return err
			}
			core = l.Items
		} else {
			n, err := k.CoreV1().Nodes().Get(ctx, name, metav1.GetOptions{})
			if err != nil {
				return err
			}
			core = []corev1.Node{*n}
		}
		available := map[string]corev1.ResourceList{}
		for _, n := range core {
			available[n.Name] = n.Status.Allocatable
			if capacity {
				available[n.Name] = n.Status.Capacity
			}
		}
		return printer.PrintNodeMetrics(items.Items, available, hide, sortBy)
	}}
	cmdutil.AddLabelSelectorFlagVar(c, &selector)
	c.Flags().BoolVar(&hide, "no-headers", false, "Hide column headers")
	c.Flags().StringVar(&sortBy, "sort-by", "", "Sort by cpu or memory")
	if kind == "pod" {
		c.Aliases = append(c.Aliases, "po")
		c.Flags().BoolVarP(&all, "all-namespaces", "A", false, "Show all namespaces")
		c.Flags().BoolVar(&containers, "containers", false, "Show individual containers")
	} else {
		c.Aliases = append(c.Aliases, "no")
		c.Flags().BoolVar(&capacity, "show-capacity", false, "Use capacity instead of allocatable")
	}
	return c
}

var fieldRequest = regexp.MustCompile(`^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$`)

func explainField(ctx context.Context, f cmdutil.Factory, arg, apiVersion string, streams genericiooptions.IOStreams) error {
	if len(arg) > 256 || strings.Count(arg, ".") > 24 || !fieldRequest.MatchString(arg) {
		return errors.New("expected a bounded resource.field path")
	}
	mapper, err := f.ToRESTMapper()
	if err != nil {
		return err
	}
	var gvr schema.GroupVersionResource
	var fields []string
	if apiVersion == "" {
		gvr, fields, err = explain.SplitAndParseResourceRequestWithMatchingPrefix(arg, mapper)
	} else {
		// With --api-version the resource is the first segment. Resolve via
		// discovery first; never construct a schema URL from user input.
		gv, parseErr := schema.ParseGroupVersion(apiVersion)
		if parseErr != nil || gv.String() != apiVersion || !validPart(gv.Version) || gv.Group != "" && !validPart(gv.Group) {
			return errors.New("expected version or group/version")
		}
		parts := strings.Split(arg, ".")
		fields = parts[1:]
		gvr, err = mapper.ResourceFor(gv.WithResource(parts[0]))
		if err == nil && gvr.GroupVersion() != gv {
			return errors.New("resource not served at requested API version")
		}
	}
	if err != nil {
		return err
	}
	gvk, err := mapper.KindFor(gvr)
	if err != nil {
		return err
	}
	route := "openapi/v3/api/v1"
	if gvk.Group != "" {
		if !validPart(gvk.Group) || !validPart(gvk.Version) {
			return wrongPath
		}
		route = "openapi/v3/apis/" + gvk.Group + "/" + gvk.Version
	} else if gvk.Version != "v1" {
		return wrongPath
	}
	client, err := f.RESTClient()
	if err != nil {
		return err
	}
	raw, err := client.Get().AbsPath(route).SetHeader("Accept", "application/json").DoRaw(context.WithValue(ctx, schemaRouteKey{}, route))
	if err != nil {
		return err
	}
	return printSchema(raw, gvk, fields, streams)
}

// Ignore paths, examples, defaults, extensions and external references. Decode
// only the current node; never recursively expand the entire schema graph.
type inspectionSchema struct {
	Type, Description string
	Ref               string `json:"$ref"`
	Properties        map[string]json.RawMessage
	Items             json.RawMessage
	AllOf             []json.RawMessage
}

func printSchema(raw []byte, gvk schema.GroupVersionKind, fields []string, streams genericiooptions.IOStreams) error {
	var doc struct {
		Components struct{ Schemas map[string]json.RawMessage }
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		return err
	}
	schemas := doc.Components.Schemas
	if len(schemas) > 4096 {
		return errors.New("too many schema components")
	}
	var cur json.RawMessage
	for _, v := range schemas {
		var id struct {
			GVKs []schema.GroupVersionKind `json:"x-kubernetes-group-version-kind"`
		}
		if err := json.Unmarshal(v, &id); err != nil {
			return err
		}
		if slices.Contains(id.GVKs, gvk) {
			if cur != nil {
				return errors.New("ambiguous resource schema")
			}
			cur = v
		}
	}
	if cur == nil {
		return errors.New("resource schema not found")
	}
	for hops := 0; hops < 64; hops++ {
		var n inspectionSchema
		if err := json.Unmarshal(cur, &n); err != nil {
			return err
		}
		if n.Ref != "" {
			key, ok := strings.CutPrefix(n.Ref, "#/components/schemas/")
			cur = schemas[key]
			if !ok || cur == nil {
				return errors.New("unsupported schema reference")
			}
			continue
		}
		if len(n.AllOf) > 0 {
			if len(n.AllOf) != 1 || len(n.Properties) != 0 {
				return errors.New("composite schema not supported")
			}
			cur = n.AllOf[0]
			continue
		}
		if len(fields) > 0 {
			if n.Type == "array" && n.Items != nil {
				cur = n.Items
				continue
			}
			cur = n.Properties[fields[0]]
			if cur == nil {
				return fmt.Errorf("field %q not found", fields[0])
			}
			fields = fields[1:]
			continue
		}
		if len(n.Description) > 8192 || len(n.Properties) > 256 {
			return errors.New("schema field exceeds display limit")
		}
		names := slices.Sorted(maps.Keys(n.Properties))
		for _, name := range names {
			if len(name) > 256 {
				return errors.New("schema field name exceeds limit")
			}
		}
		_, err := fmt.Fprintf(streams.Out, "KIND: %s\nVERSION: %s\nTYPE: %s\nDESCRIPTION: %s\nFIELDS: %s\n", gvk.Kind, gvk.GroupVersion(), n.Type, n.Description, strings.Join(names, ", "))
		return err
	}
	return errors.New("schema reference depth exceeds limit")
}
