package console

import (
	"github.com/spf13/cobra"
	"k8s.io/cli-runtime/pkg/genericiooptions"
	"k8s.io/kubectl/pkg/cmd/apiresources"

	"k8s.io/kubectl/pkg/cmd/events"

	"fmt"
	cmdutil "k8s.io/kubectl/pkg/cmd/util"
)

// Register only options whose complete/validate/run lifecycle can execute in a
// request. Do not mount upstream Cobra Run callbacks: CheckErr exits the process.
func addInfoCommands(root *cobra.Command, f *cmdutil.Factory, streams genericiooptions.IOStreams, scope *requestScope) {
	var showEvents bool
	dc := &cobra.Command{Use: "describe RESOURCE NAME | RESOURCE/NAME", Short: "Describe one resource, including diagnostics for Pods", Args: cobra.RangeArgs(1, 2), RunE: func(c *cobra.Command, args []string) error {
		return describeOne(c.Context(), *f, args, streams, showEvents)
	}}
	dc.Flags().BoolVar(&showEvents, "show-events", true, "Include related events for a namespaced object")
	lc := logCommand(f, streams, scope)
	e := events.NewEventsFlags(nil, streams)
	ec := &cobra.Command{Use: "events", Short: "List or watch events", Args: cobra.NoArgs, RunE: func(c *cobra.Command, a []string) error {
		e.RESTClientGetter = *f
		o, err := e.ToOptions()
		if err != nil {
			return err
		}
		if err = o.Validate(); err != nil {
			return err
		}
		return o.Run()
	}}
	e.AddFlags(ec)
	ar := apiresources.NewAPIResourceOptions(streams)
	ac := &cobra.Command{Use: "api-resources", Short: "List resources advertised by the API server", Args: cobra.NoArgs, RunE: func(c *cobra.Command, a []string) error {
		if err := ar.Complete(*f, c, a); err != nil {
			return err
		}
		if err := ar.Validate(); err != nil {
			return err
		}
		return ar.RunAPIResources()
	}}
	ac.Flags().StringVar(&ar.APIGroup, "api-group", "", "Filter by group")
	ac.Flags().BoolVar(&ar.Namespaced, "namespaced", true, "Filter by scope")
	ac.Flags().StringSliceVar(&ar.Verbs, "verbs", nil, "Filter by verbs")
	ac.Flags().StringVarP(ar.PrintFlags.OutputFormat, "output", "o", "", "Output format: name, wide, json or yaml")
	ac.Flags().BoolVar(ar.PrintFlags.NoHeaders, "no-headers", false, "Hide headers")
	av := apiresources.NewAPIVersionsOptions(streams)
	vc := &cobra.Command{Use: "api-versions", Short: "List served group versions", Args: cobra.NoArgs, RunE: func(c *cobra.Command, a []string) error {
		if err := av.Complete(*f, c, a); err != nil {
			return err
		}
		return av.RunAPIVersions()
	}}
	ver := &cobra.Command{Use: "version", Short: "Print the selected API server version", Args: cobra.NoArgs, RunE: func(c *cobra.Command, args []string) error {
		d, err := (*f).ToDiscoveryClient()
		if err != nil {
			return err
		}
		v, err := d.ServerVersion()
		if err != nil {
			return err
		}
		_, err = fmt.Fprintln(streams.Out, "Server Version:", v.GitVersion)
		return err
	}}
	root.AddCommand(dc, lc, ec, ac, vc, ver)
	addInspectionCommands(root, f, streams)
}
