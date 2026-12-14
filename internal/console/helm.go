package console

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"

	release "helm.sh/helm/v4/pkg/release/v1"
	"helm.sh/helm/v4/pkg/storage/driver"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/cli-runtime/pkg/genericiooptions"
	core "k8s.io/client-go/kubernetes/typed/core/v1"
	"k8s.io/client-go/rest"
	"sigs.k8s.io/yaml"
)

// Read storage metadata rather than running the upstream status action: that
// action follows the stored manifest and fetches arbitrary workload resources.
func helm(ctx context.Context, cfg *rest.Config, namespace string, args []string, streams genericiooptions.IOStreams) error {
	if len(args) == 1 && (args[0] == "help" || args[0] == "--help" || args[0] == "-h") {
		var text strings.Builder
		text.WriteString("Read-only Helm · selected namespace only. Stored get output can contain secrets.\n")
		for _, form := range helmForms {
			fmt.Fprintf(&text, "helm %s", strings.Join(form.Path, " "))
			if form.Release {
				text.WriteString(" NAME")
			}
			fmt.Fprintf(&text, "  --%s\n", strings.Join(form.Flags, " --"))
		}
		text.WriteString("compare values requires --from N --to N and shows change counts only.\n")
		_, err := fmt.Fprint(streams.Out, text.String())
		return err
	}
	o, err := parseHelm(namespace, args)
	if err != nil {
		return err
	}
	selector := labels.Set{"owner": "helm"}
	if o.name != "" {
		selector["name"] = o.name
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
	expected := url.Values{"labelSelector": {selector.AsSelector().String()}}
	if o.op == "list" {
		expected.Set("limit", "100")
	}
	pinned.Wrap(func(next http.RoundTripper) http.RoundTripper {
		return roundTrip(func(r *http.Request) (*http.Response, error) {
			if r.URL.RawQuery != expected.Encode() || (o.op == "list" && r.Header.Get("Accept") != helmListAccept) {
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
	latest, versions, err := readHelmStorage(ctx, client, namespace, o, selector, expected)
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
			return errors.New("helm Secret list exceeds 8 MiB")
		}
		if errors.Is(err, errHelmDecodedLimit) {
			return errHelmDecodedLimit
		}
		if errors.Is(err, errHelmListLimit) {
			return errHelmListLimit
		}
		if errors.Is(err, errHelmIncomplete) {
			return errHelmIncomplete
		}
		if apierrors.IsForbidden(err) {
			return errors.New("forbidden: cannot list release Secrets in selected namespace")
		}
		return errors.New("cannot read Helm release Secrets")
	}
	if err != nil {
		return driver.ErrReleaseNotFound
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	result, err := o.result(ctx, latest, versions)
	if err != nil {
		return err
	}
	return writeHelmResult(ctx, streams, o, result)
}

func readHelmStorage(ctx context.Context, client *core.CoreV1Client, namespace string, o helmOptions, selector labels.Set, expected url.Values) (map[string]*release.Release, map[int]*release.Release, error) {
	if o.op == "list" {
		latest, err := helmListMetadata(ctx, client.RESTClient(), namespace, expected)
		return latest, nil, err
	}
	secrets := &boundedHelmSecrets{SecretInterface: client.Secrets(namespace), owner: ctx}
	rels, err := driver.NewSecrets(secrets).Query(selector)
	if err != nil {
		return nil, nil, err
	}
	// Query silently skips malformed releases. Never present an incomplete history.
	if len(rels) != secrets.count {
		return nil, nil, errHelmIncomplete
	}
	// Validate the full response before selecting or emitting even one revision.
	type key struct {
		name    string
		version int
	}
	seen := make(map[key]bool, len(rels))
	latest := map[string]*release.Release{}
	versions := map[int]*release.Release{}
	for _, item := range rels {
		r, ok := item.(*release.Release)
		if !ok || r == nil || r.Info == nil || r.Namespace != namespace || r.Version < 1 || !validPart(r.Name) || len(r.Name) > 53 || (o.name != "" && r.Name != o.name) {
			return nil, nil, errHelmIncomplete
		}
		id := key{r.Name, r.Version}
		if seen[id] || !validHelmStatus(r.Info.Status) {
			return nil, nil, errHelmIncomplete
		}
		seen[id] = true
		if prev := latest[r.Name]; prev == nil || prev.Version < r.Version {
			latest[r.Name] = r
		}
		if o.name != "" {
			versions[r.Version] = r
		}
	}
	return latest, versions, nil
}

func writeHelmResult(ctx context.Context, streams genericiooptions.IOStreams, o helmOptions, result any) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if text, ok := result.(string); ok {
		_, err := streams.Out.Write([]byte(text))
		return err
	}
	if o.format == "yaml" {
		b, err := yaml.Marshal(result)
		if err != nil {
			return errors.New("cannot format Helm output")
		}
		_, err = streams.Out.Write(b)
		return err
	}
	return json.NewEncoder(streams.Out).Encode(result)
}
