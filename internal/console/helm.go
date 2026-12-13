package console

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/spf13/pflag"
	release "helm.sh/helm/v4/pkg/release/v1"
	"helm.sh/helm/v4/pkg/storage/driver"
	"io"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/apimachinery/pkg/util/validation"
	"k8s.io/cli-runtime/pkg/genericiooptions"
	core "k8s.io/client-go/kubernetes/typed/core/v1"
	"k8s.io/client-go/rest"
	"net/http"
	"net/url"
	"sigs.k8s.io/yaml"
	"slices"
	"sort"
	"strings"
)

type helmRow struct {
	Name      string `json:"name"`
	Namespace string `json:"namespace"`
	Revision  int    `json:"revision"`
	Status    string `json:"status"`
}

// Only these complete positional forms dispatch. Completion uses the same
// paths, release slots and flag definitions, never a separate Helm grammar.
type helmForm struct {
	Path    []string `json:"path"`
	Release bool     `json:"release"`
}

var helmForms = []helmForm{
	{[]string{"list"}, false},
	{[]string{"status"}, true},
	{[]string{"history"}, true},
	{[]string{"get", "values"}, true},
}

var helmFormats = []string{"json", "yaml"}

func helmFlags(namespace string) (*pflag.FlagSet, *string, *string) {
	flags := pflag.NewFlagSet("helm", pflag.ContinueOnError)
	flags.SetOutput(io.Discard)
	ns := flags.StringP("namespace", "n", namespace, "Selected namespace")
	format := flags.StringP("output", "o", helmFormats[0], strings.Join(helmFormats, " or "))
	return flags, ns, format
}

// Read storage metadata rather than running the upstream status action: that
// action follows the stored manifest and fetches arbitrary workload resources.
func helm(ctx context.Context, cfg *rest.Config, namespace string, args []string, streams genericiooptions.IOStreams) error {
	flags, ns, format := helmFlags(namespace)
	if err := flags.Parse(args); err != nil {
		return errors.New("unsupported helm flag or missing flag value")
	}
	args = flags.Args()
	if len(validation.IsDNS1123Label(namespace)) != 0 || *ns != namespace {
		return errors.New("helm requires the selected namespace")
	}
	if !slices.Contains(helmFormats, *format) {
		return errors.New("expected json or yaml")
	}
	name := ""
	op := ""
	for _, form := range helmForms {
		n := len(form.Path)
		if len(args) < n || !slices.Equal(args[:n], form.Path) {
			continue
		}
		if form.Release {
			if len(args) != n+1 {
				continue
			}
			name = args[n]
		} else if len(args) != n {
			continue
		}
		op = strings.Join(form.Path, " ")
		break
	}
	if op == "" {
		return errors.New("expected helm list, status NAME, history NAME or get values NAME")
	}
	selector := labels.Set{"owner": "helm"}
	if op != "list" {
		if !validPart(name) || len(name) > 53 {
			return errors.New("invalid release name")
		}
		selector["name"] = name
	}
	scope := requestScope{command: "get", namespace: namespace, routes: map[string]bool{"api/v1/secrets": true}}
	pinned, err := scope.pin(ctx, cfg)
	if err != nil {
		return err
	}
	base, _, err := rest.DefaultServerUrlFor(pinned)
	if err != nil {
		return err
	}
	// With an empty server path URL.JoinPath can yield a relative Path.
	// Compare absolute escaped paths; never normalize the outgoing request.
	path := strings.TrimSuffix(base.EscapedPath(), "/") + "/api/v1/namespaces/" + namespace + "/secrets"
	pinned.Wrap(func(next http.RoundTripper) http.RoundTripper {
		return roundTrip(func(r *http.Request) (*http.Response, error) {
			q, err := url.ParseQuery(r.URL.RawQuery)
			if err != nil || len(q) != 1 || len(q["labelSelector"]) != 1 || q.Get("labelSelector") != selector.AsSelector().String() {
				return nil, scope.deny("Helm storage selector mismatch")
			}
			if r.URL.EscapedPath() != path {
				return nil, scope.deny("Helm storage collection path mismatch")
			}
			resp, err := next.RoundTrip(r)
			if err == nil {
				resp.Body = http.MaxBytesReader(nil, resp.Body, helmResponseLimit)
			}
			return resp, err
		})
	})
	client, err := core.NewForConfig(pinned)
	if err != nil {
		return errors.New("cannot initialize Helm storage client")
	}
	secrets := &boundedHelmSecrets{SecretInterface: client.Secrets(namespace), owner: ctx}
	rels, err := driver.NewSecrets(secrets).Query(selector)
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if reason := scope.reason.Load(); reason != nil {
		return *reason
	}
	if err != nil && !errors.Is(err, driver.ErrReleaseNotFound) {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		var sizeErr *http.MaxBytesError
		if errors.As(err, &sizeErr) {
			return errors.New("Helm Secret list exceeds 8 MiB")
		}
		if errors.Is(err, errHelmDecodedLimit) {
			return errHelmDecodedLimit
		}
		if errors.Is(err, errHelmIncomplete) {
			return errHelmIncomplete
		}
		if apierrors.IsForbidden(err) {
			return errors.New("forbidden: cannot list release Secrets in selected namespace")
		}
		return errors.New("cannot read Helm release Secrets")
	}
	// Query silently skips malformed releases. Never present an incomplete history.
	if len(rels) != secrets.count {
		return errHelmIncomplete
	}
	rows := make([]helmRow, 0, len(rels))
	latest := map[string]*release.Release{}
	for _, item := range rels {
		r, ok := item.(*release.Release)
		if !ok || r == nil || r.Info == nil || r.Namespace != namespace || r.Version < 1 || !validPart(r.Name) || (name != "" && r.Name != name) {
			return errors.New("invalid stored Helm release")
		}
		if prev := latest[r.Name]; prev == nil || prev.Version < r.Version {
			latest[r.Name] = r
		}
		if op == "history" {
			rows = append(rows, helmRow{r.Name, namespace, r.Version, r.Info.Status.String()})
		}
	}
	var result any
	if op != "list" && latest[name] == nil {
		return driver.ErrReleaseNotFound
	}
	switch op {
	case "list":
		for _, r := range latest {
			rows = append(rows, helmRow{r.Name, namespace, r.Version, r.Info.Status.String()})
		}
		sort.Slice(rows, func(i, j int) bool { return rows[i].Name < rows[j].Name })
		result = rows
	case "history":
		sort.Slice(rows, func(i, j int) bool { return rows[i].Revision < rows[j].Revision })
		result = rows
	case "status":
		r := latest[name]
		result = helmRow{name, namespace, r.Version, r.Info.Status.String()}
	case "get values":
		result = latest[name].Config
		if latest[name].Config == nil {
			result = map[string]any{}
		}
	}
	if *format == "yaml" {
		b, err := yaml.Marshal(result)
		if err != nil {
			return err
		}
		_, err = streams.Out.Write(b)
		return err
	}
	return json.NewEncoder(streams.Out).Encode(result)
}
