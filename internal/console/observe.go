package console

import (
	"context"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"

	"github.com/spf13/cobra"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/apimachinery/pkg/util/validation"
	"k8s.io/apimachinery/pkg/util/wait"
	"k8s.io/cli-runtime/pkg/genericiooptions"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
)

const observeLimit = 5 * time.Minute

type observeOptions struct {
	revision   int64
	watch      bool
	timeout    time.Duration
	conditions []string
	output     string
}

func addObserveCommands(root *cobra.Command, cfg *rest.Config, streams genericiooptions.IOStreams, scope *requestScope) {
	rollout := &cobra.Command{Use: "rollout", Short: "Inspect workload rollouts", Args: cobra.NoArgs, RunE: func(c *cobra.Command, args []string) error { return c.Help() }}
	root.AddCommand(rollout)
	for _, verb := range []string{"history", "status", "wait"} {
		o := observeOptions{timeout: 30 * time.Second}
		c := &cobra.Command{Use: verb + " RESOURCE/NAME", Args: cobra.RangeArgs(1, 2), RunE: func(c *cobra.Command, args []string) error {
			return o.run(c.Context(), verb, cfg, scope, streams, args)
		}}
		switch verb {
		case "history":
			c.Short = "Show revisions of one workload"
			c.Flags().StringVarP(&o.output, "output", "o", "", "Print one specified revision as json or yaml")
		case "status":
			c.Short = "Wait for one rollout (use --watch=false for one check)"
			c.Flags().BoolVarP(&o.watch, "watch", "w", true, "Wait for completion")
		case "wait":
			c.Short = "Wait for one named resource"
			c.Flags().StringArrayVar(&o.conditions, "for", nil, "One of create, delete, condition=TYPE[=VALUE] or jsonpath={.path}[=VALUE]")
		}
		if verb != "history" {
			c.Flags().DurationVar(&o.timeout, "timeout", o.timeout, "Deadline (maximum 5m; wait accepts 0 for one check)")
		}
		if verb != "wait" {
			c.Flags().Int64Var(&o.revision, "revision", 0, "Revision number (0 for default)")
			rollout.AddCommand(c)
		} else {
			root.AddCommand(c)
		}
	}
}
func (o observeOptions) run(parent context.Context, verb string, cfg *rest.Config, scope *requestScope, streams genericiooptions.IOStreams, args []string) error {
	kind, name, err := observeArgs(args)
	if err != nil {
		return err
	}
	if o.timeout < 0 || (o.timeout == 0 && verb != "wait") || o.timeout > observeLimit {
		return fmt.Errorf("timeout must be at most %s and positive (wait also accepts 0 for one check)", observeLimit)
	}
	if o.revision < 0 {
		return errors.New("revision must be nonnegative")
	}
	if o.output != "" && (o.revision == 0 || o.output != "json" && o.output != "yaml") {
		return errors.New("history output requires --revision=N (N > 0) and -o json or yaml")
	}
	if verb == "wait" && (len(o.conditions) != 1 || !observeCondition(o.conditions[0])) {
		return errors.New("expected one --for=create, delete, condition=TYPE[=True|False|Unknown] or jsonpath={.field.path}[=VALUE]")
	}
	budget := o.timeout
	if budget == 0 {
		budget = 30 * time.Second
	}
	ctx, cancel := context.WithTimeout(parent, budget)
	defer cancel()
	// Reuse ordinary GET authority, never log/subresource or all-namespace authority.
	// Pin to the child deadline as kubectl viewers/builders may use background contexts.
	scope.command = "get"
	g, err := scope.client(ctx, cfg, scope.namespace)
	if err != nil {
		return err
	}
	if _, err = scope.discover(g); err != nil {
		return err
	}
	mapper, err := g.ToRESTMapper()
	if err != nil {
		return err
	}
	res, err := mapper.ResourceFor(schema.ParseGroupResource(kind).WithVersion(""))
	if err != nil {
		return err
	}
	key := observeRoute(res)
	ns, ok := scope.routes[key]
	if !ok {
		return errors.New("target is not a discovered readable resource")
	}
	allowed := map[string]bool{key: ns}
	if verb != "wait" {
		if res.Group != "apps" || res.Version != "v1" || !ns {
			return errors.New("expected an apps/v1 rollout workload")
		}
		related := "controllerrevisions"
		switch res.Resource {
		case "deployments":
			related = "replicasets"
		case "statefulsets", "daemonsets":
		default:
			return errors.New("unsupported rollout workload")
		}
		if verb == "history" {
			child := res
			child.Resource = related
			k := observeRoute(child)
			if !scope.routes[k] {
				return fmt.Errorf("%s not discovered in namespace scope", related)
			}
			allowed[k] = true
		}
	}
	scope.routes = allowed
	if verb == "wait" {
		client, err := dynamic.NewForConfig(g.cfg)
		if err != nil {
			return err
		}
		namespace := ""
		if ns {
			namespace = g.namespace
		}
		return observeWait(ctx, client.Resource(res).Namespace(namespace), res.GroupResource().String(), name, o.conditions[0], o.timeout == 0, streams.Out)

	}
	gvk, err := mapper.KindFor(res)
	if err != nil {
		return err
	}
	gk := gvk.GroupKind()
	if verb == "history" {
		client, err := kubernetes.NewForConfig(g.cfg)
		if err != nil {
			return err
		}
		return observeHistory(ctx, client.AppsV1(), res.Resource, g.namespace, name, o.revision, o.output, streams.Out)
	}
	if o.revision != 0 && res.Resource != "deployments" {
		return errors.New("status --revision is supported only for deployments")
	}
	viewer, err := observeStatusViewerFor(gk)
	if err != nil {
		return err
	}
	client, err := dynamic.NewForConfig(g.cfg)
	if err != nil {
		return err
	}
	return observeStatus(ctx, client.Resource(res).Namespace(g.namespace), name, viewer, o, streams.Out)
}

func observeArgs(args []string) (string, string, error) {
	if len(args) == 1 {
		args = strings.Split(args[0], "/")
	}
	if len(args) != 2 || !validPart(args[0]) || !validPart(args[1]) {
		return "", "", errors.New("expected one RESOURCE/NAME or RESOURCE NAME")
	}
	return args[0], args[1], nil
}
func observeRoute(r schema.GroupVersionResource) string {
	if r.Group == "" {
		return "api/" + r.Version + "/" + r.Resource
	}
	return "apis/" + r.GroupVersion().String() + "/" + r.Resource
}
func observeCondition(s string) bool {
	if s == "create" || s == "delete" {
		return true
	}
	if strings.HasPrefix(s, "jsonpath=") {
		_, _, ok := waitPath(s)
		return ok
	}
	s, ok := strings.CutPrefix(s, "condition=")
	if !ok {
		return false
	}
	k, v, has := strings.Cut(s, "=")
	return len(validation.IsQualifiedName(k)) == 0 && (!has || strings.EqualFold(v, "true") || strings.EqualFold(v, "false") || strings.EqualFold(v, "unknown"))
}

// Poll one named GET rather than using upstream's process-wide signal handler.
// A replacement is not completion of the rollout originally observed.
func observeStatus(ctx context.Context, r dynamic.ResourceInterface, name string, viewer observeStatusViewer, o observeOptions, out io.Writer) error {
	var uid types.UID
	var previous string
	return wait.PollUntilContextCancel(ctx, 500*time.Millisecond, true, func(ctx context.Context) (bool, error) {
		obj, err := r.Get(ctx, name, metav1.GetOptions{})
		if err != nil {
			return false, err
		}
		if uid != "" && obj.GetUID() != uid {
			return false, errors.New("rollout object was replaced")
		}
		uid = obj.GetUID()
		msg, done, err := viewer.Status(obj, o.revision)
		if err != nil {
			return false, err
		}
		if msg != previous {
			if _, err = io.WriteString(out, msg); err != nil {
				return false, err
			}
			previous = msg
		}
		return done || !o.watch, nil
	})
}
