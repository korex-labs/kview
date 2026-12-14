// Package console dispatches a closed set of embedded, request-scoped clients.
package console

import (
	"context"
	"errors"
	"github.com/spf13/cobra"
	"k8s.io/apimachinery/pkg/api/meta"
	"k8s.io/apimachinery/pkg/util/validation"
	"k8s.io/cli-runtime/pkg/genericiooptions"
	"k8s.io/client-go/discovery"

	"k8s.io/client-go/rest"
	"k8s.io/client-go/restmapper"
	"k8s.io/client-go/tools/clientcmd"
	clientapi "k8s.io/client-go/tools/clientcmd/api"
	"k8s.io/kubectl/pkg/cmd/get"
	cmdutil "k8s.io/kubectl/pkg/cmd/util"
	"slices"
	"strings"
)

type client func(context.Context, *rest.Config, string, []string, genericiooptions.IOStreams) error

var clients = map[string]client{"kubectl": kubectl, "k": kubectl, "helm": helm, "h": helm}

func Run(ctx context.Context, cfg *rest.Config, namespace, line string, streams genericiooptions.IOStreams) error {
	args := strings.Fields(line)
	if len(args) == 1 && args[0] == "help" {
		args = []string{"kubectl", "--help"}
	}
	// Cobra exposes internal shell-completion entry points even when the public
	// completion command is disabled. Never dispatch those in an HTTP console.
	for _, a := range args {
		if strings.HasPrefix(a, "__") {
			return errors.New("unsupported command")
		}
	}
	if len(args) == 0 || clients[args[0]] == nil {
		return errors.New("expected kubectl, k, helm or h")
	}
	return clients[args[0]](ctx, cfg, namespace, args[1:], streams)
}

// Only the namespace loader is needed by GetOptions.Complete. It has no
// filesystem loading rules or context/credential overrides from the command.
type getter struct {
	cfg       *rest.Config
	disc      discovery.CachedDiscoveryInterface
	namespace string
}

func (g getter) ToRESTConfig() (*rest.Config, error)                            { return rest.CopyConfig(g.cfg), nil }
func (g getter) ToDiscoveryClient() (discovery.CachedDiscoveryInterface, error) { return g.disc, nil }
func (g getter) ToRESTMapper() (meta.RESTMapper, error) {
	return restmapper.NewShortcutExpander(restmapper.NewDeferredDiscoveryRESTMapper(g.disc), g.disc, nil), nil
}
func (g getter) ToRawKubeConfigLoader() clientcmd.ClientConfig {
	return clientcmd.NewDefaultClientConfig(clientapi.Config{}, &clientcmd.ConfigOverrides{Context: clientapi.Context{Namespace: g.namespace}})
}

func kubectl(ctx context.Context, cfg *rest.Config, namespace string, args []string, streams genericiooptions.IOStreams) error {
	var scope requestScope
	root := kubectlCommand(ctx, cfg, namespace, streams, &scope)
	root.SetArgs(args)
	err := root.ExecuteContext(ctx)
	if reason := scope.reason.Load(); reason != nil {
		return *reason
	}
	return err
}

var outputFormats = []string{"wide", "name", "json", "yaml"}

func validateResources(args []string) error {
	for _, arg := range args {
		parts := strings.Split(arg, "/")
		if len(parts) > 2 {
			return errors.New("expected resource or resource/name")
		}
		for i, part := range parts {
			names := []string{part}
			if i == 0 && len(parts) == 1 {
				names = strings.Split(part, ",")
			}
			for _, name := range names {
				if !validPart(name) {
					return errors.New("invalid resource or name")
				}
			}
		}
	}
	return nil
}

func kubectlCommand(ctx context.Context, cfg *rest.Config, namespace string, streams genericiooptions.IOStreams, scope *requestScope) *cobra.Command {
	root := &cobra.Command{Use: "kubectl", SilenceUsage: true, SilenceErrors: true}
	root.SetOut(streams.Out)
	root.SetErr(streams.ErrOut)
	root.CompletionOptions.DisableDefaultCmd = true
	// Use upstream get's lifecycle but NOT NewCmdGet's process-exiting CheckErr wrapper.
	var f cmdutil.Factory
	o := get.NewGetOptions("kubectl", streams)
	cmd := &cobra.Command{Use: "get RESOURCE [NAME]", Short: "List, read or watch resources", Args: cobra.MinimumNArgs(1), RunE: func(cmd *cobra.Command, args []string) error {
		if format := *o.PrintFlags.OutputFormat; format != "" && !slices.Contains(outputFormats, format) {
			return errors.New("unsupported output format")
		}
		if err := validateResources(args); err != nil {
			return err
		}
		if err := o.Complete(f, cmd, args); err != nil {
			return err
		}
		if err := o.Validate(); err != nil {
			return err
		}
		return o.Run(f, args)
	}}
	cmd.Aliases = []string{"list"}
	root.AddCommand(cmd)
	addInfoCommands(root, &f, streams, scope)
	addObserveCommands(root, cfg, streams, scope)
	root.PersistentPreRunE = func(cmd *cobra.Command, args []string) error {
		if cmd.Name() == "help" {
			return nil
		}
		if len(validation.IsDNS1123Label(namespace)) != 0 {
			return errors.New("invalid namespace")
		}
		scope.namespace = namespace
		scope.command = cmd.Name()
		scope.allNamespaces, _ = cmd.Flags().GetBool("all-namespaces")
		g, err := scope.client(ctx, cfg, namespace)
		if err != nil {
			return err
		}
		f = cmdutil.NewFactory(g)
		switch scope.command {
		case "logs":
			scope.logPod = podName(args[0])
		case "get", "describe", "events":
			_, err = scope.discover(g)
		}
		return err
	}
	cmdutil.AddLabelSelectorFlagVar(cmd, &o.LabelSelector)
	cmd.Flags().StringVar(&o.FieldSelector, "field-selector", "", "Filter by field")
	root.PersistentFlags().StringVarP(&namespace, "namespace", "n", namespace, "Namespace")
	flags := cmd.Flags()
	flags.StringVarP(o.PrintFlags.OutputFormat, "output", "o", "", "Output: wide, name, json or yaml")
	flags.BoolVar(o.PrintFlags.NoHeaders, "no-headers", false, "Hide column headers")
	flags.BoolVar(&o.IgnoreNotFound, "ignore-not-found", false, "Suppress NotFound for named objects")
	human := o.PrintFlags.HumanReadableFlags
	flags.BoolVar(human.ShowLabels, "show-labels", false, "Show all labels in the last column")
	flags.BoolVar(human.ShowKind, "show-kind", false, "Show the resource kind")
	flags.StringSliceVarP(human.ColumnLabels, "label-columns", "L", nil, "Show the specified labels as columns")
	flags.BoolVarP(&o.Watch, "watch", "w", false, "Watch for changes")
	flags.BoolVarP(&o.AllNamespaces, "all-namespaces", "A", false, "List across namespaces")
	return root
}
