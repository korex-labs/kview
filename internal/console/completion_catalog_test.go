package console

import (
	"bytes"
	"context"
	"encoding/json"
	"maps"
	"os"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/spf13/cobra"
	"github.com/spf13/pflag"
	"k8s.io/cli-runtime/pkg/genericiooptions"
)

//go:generate env KVIEW_UPDATE_COMPLETION=1 go test -run ^TestCompletionCatalog$ -count=1 .

// Generate offline from the same command tree used for dispatch.
func TestCompletionCatalog(t *testing.T) {
	root := kubectlCommand(context.Background(), nil, "default", genericiooptions.IOStreams{}, &requestScope{})
	root.InitDefaultHelpCmd()
	flags := func(c *cobra.Command) map[string]string {
		c.InitDefaultHelpFlag()
		out := map[string]string{}
		add := func(f *pflag.Flag) {
			if f.Hidden || f.Deprecated != "" {
				return
			}
			out["--"+f.Name] = f.Value.Type()
			if f.Shorthand != "" {
				out["-"+f.Shorthand] = f.Value.Type()
			}
		}
		c.LocalFlags().VisitAll(add)
		c.InheritedFlags().VisitAll(add)
		return out
	}
	verbs := map[string]map[string]string{}
	for _, c := range root.Commands() {
		if !c.Hidden {
			verbs[c.Name()] = flags(c)
			for _, child := range c.Commands() {
				if !child.Hidden {
					verbs[c.Name()+" "+child.Name()] = flags(child)
				}
			}
			for _, alias := range c.Aliases {
				verbs[alias] = flags(c)
			}
		}
	}
	short := map[string]string{"pods": "po", "services": "svc", "nodes": "no", "namespaces": "ns", "events": "ev", "configmaps": "cm", "persistentvolumes": "pv", "persistentvolumeclaims": "pvc", "serviceaccounts": "sa", "endpoints": "ep", "replicationcontrollers": "rc", "deployments": "deploy", "daemonsets": "ds", "statefulsets": "sts", "replicasets": "rs", "cronjobs": "cj", "ingresses": "ing", "networkpolicies": "netpol"}
	types := map[string]bool{}
	// Offline hints only. These names do not authorize any API request.
	for _, n := range strings.Fields("pods services nodes namespaces events configmaps secrets persistentvolumes persistentvolumeclaims serviceaccounts endpoints replicationcontrollers deployments daemonsets statefulsets replicasets jobs cronjobs ingresses networkpolicies") {
		types[n] = true
		if alias := short[n]; alias != "" {
			types[alias] = true
		}
	}
	// Match the registered top-level handler, including all its aliases.
	var helmClients []string
	for name, handler := range clients {
		if reflect.ValueOf(handler).Pointer() == reflect.ValueOf(helm).Pointer() {
			helmClients = append(helmClients, name)
		}
	}
	slices.Sort(helmClients)
	set, _, _ := helmFlags("")
	helmTypes := map[string]string{}
	helmOptions := map[string]string{}
	set.VisitAll(func(f *pflag.Flag) {
		helmTypes[f.Name] = f.Value.Type()
		helmOptions["--"+f.Name] = f.Name
		if f.Shorthand != "" {
			helmOptions["-"+f.Shorthand] = f.Name
		}
	})
	data, err := json.MarshalIndent(map[string]any{
		"clients": slices.Sorted(maps.Keys(clients)), "verbs": verbs, "flags": flags(root),
		"resources": slices.Sorted(maps.Keys(types)), "formats": outputFormats,
		"helm": map[string]any{"clients": helmClients, "forms": helmForms, "flags": helmOptions, "types": helmTypes, "formats": helmFormats},
	}, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	data = append(data, '\n')
	const path = "../../ui/src/components/activity/localCommandCatalog.generated.json"
	if os.Getenv("KVIEW_UPDATE_COMPLETION") == "1" {
		if err := os.WriteFile(path, data, 0644); err != nil {
			t.Fatal(err)
		}
		return
	}
	got, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(got, data) {
		t.Fatal("stale completion catalog; run go generate ./internal/console")
	}
}
