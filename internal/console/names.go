package console

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"slices"
	"strconv"
	"strings"
	"time"

	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/util/validation"
	"k8s.io/client-go/rest"
)

// Names samples one page. Never negotiate a full-object fallback or follow a
// continuation: completing a word should not enumerate an entire namespace.
func Names(ctx context.Context, cfg *rest.Config, namespace, resource string) ([]string, error) {
	helmRelease := resource == "helm:release"
	if len(validation.IsDNS1123Label(namespace)) != 0 || (!helmRelease && !validPart(resource)) {
		return nil, errors.New("invalid completion scope")
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	s := requestScope{command: "names", namespace: namespace}
	g, err := s.client(ctx, cfg, namespace)
	if err != nil {
		return nil, err
	}
	if helmRelease {
		s.namePath = "api/v1/namespaces/" + namespace + "/secrets"
	} else {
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
	}
	request := g.disc.RESTClient().Get().AbsPath(s.namePath).SetHeader("Accept", "application/json;as=PartialObjectMetadataList;g=meta.k8s.io;v=v1").Param("limit", "100")
	if helmRelease {
		request.Param("labelSelector", "owner=helm")
	}
	raw, err := request.DoRaw(ctx)
	if err != nil {
		return nil, err
	}
	var list struct {
		APIVersion, Kind string
		Items            []struct {
			Metadata struct {
				Name, Namespace string
				Labels          map[string]string
			}
		}
	}
	if err = json.Unmarshal(raw, &list); err != nil || list.Kind != "PartialObjectMetadataList" || list.APIVersion != "meta.k8s.io/v1" || len(list.Items) > 100 {
		return nil, errors.New("expected bounded partial metadata list")
	}
	names := map[string]bool{}
	for _, it := range list.Items {
		if it.Metadata.Namespace == namespace && validPart(it.Metadata.Name) {
			name := it.Metadata.Name
			if helmRelease {
				name = it.Metadata.Labels["name"]
				rev, ok := strings.CutPrefix(it.Metadata.Name, "sh.helm.release.v1."+name+".v")
				n, e := strconv.ParseUint(rev, 10, 31)
				if !ok || e != nil || n == 0 || it.Metadata.Labels["owner"] != "helm" || len(name) > 53 || !validPart(name) {
					continue
				}
			}
			names[name] = true
		}
	}
	result := make([]string, 0, len(names))
	result = slices.AppendSeq(result, maps.Keys(names))
	slices.Sort(result)
	return result, nil
}
