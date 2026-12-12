package console

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"slices"
	"strings"
	"time"

	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/util/validation"
	"k8s.io/client-go/rest"
)

// Names samples one page. Never negotiate a full-object fallback or follow a
// continuation: completing a word should not enumerate an entire namespace.
func Names(ctx context.Context, cfg *rest.Config, namespace, resource string) ([]string, error) {
	if len(validation.IsDNS1123Label(namespace)) != 0 || !validPart(resource) {
		return nil, errors.New("invalid completion scope")
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	s := requestScope{command: "names", namespace: namespace}
	g, err := s.client(ctx, cfg, namespace)
	if err != nil {
		return nil, err
	}
	if _, err = s.discover(g); err != nil {
		return nil, err
	}
	mapper, err := g.ToRESTMapper()
	if err != nil {
		return nil, err
	}
	res, err := mapper.ResourceFor(schema.ParseGroupResource(resource).WithVersion(""))
	if err != nil {
		return nil, err
	}
	route := observeRoute(res)
	if !s.routes[route] {
		return nil, errors.New("not a readable namespaced resource")
	}
	s.namePath = strings.TrimSuffix(route, res.Resource) + "namespaces/" + namespace + "/" + res.Resource
	raw, err := g.disc.RESTClient().Get().AbsPath(s.namePath).SetHeader("Accept", "application/json;as=PartialObjectMetadataList;g=meta.k8s.io;v=v1").Param("limit", "100").DoRaw(ctx)
	if err != nil {
		return nil, err
	}
	var list struct {
		APIVersion, Kind string
		Items            []struct {
			Metadata struct{ Name, Namespace string }
		}
	}
	if err = json.Unmarshal(raw, &list); err != nil || list.Kind != "PartialObjectMetadataList" || list.APIVersion != "meta.k8s.io/v1" || len(list.Items) > 100 {
		return nil, errors.New("expected bounded partial metadata list")
	}
	names := map[string]bool{}
	for _, it := range list.Items {
		if it.Metadata.Namespace == namespace && validPart(it.Metadata.Name) {
			names[it.Metadata.Name] = true
		}
	}
	result := make([]string, 0, len(names))
	result = slices.AppendSeq(result, maps.Keys(names))
	slices.Sort(result)
	return result, nil
}
