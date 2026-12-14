package console

import (
	"context"
	"encoding/json"
	"errors"
	"helm.sh/helm/v4/pkg/release/common"
	release "helm.sh/helm/v4/pkg/release/v1"
	"k8s.io/client-go/rest"
	"net/url"
	"strconv"
)

const helmListAccept = "application/json;as=PartialObjectMetadataList;g=meta.k8s.io;v=v1"

var errHelmListLimit = errors.New("helm metadata scan limit exceeded; use helm status NAME")

// Read only the labels needed for list. Filter and paginate output only after
// selecting the highest revision across the complete Kubernetes snapshot.
func helmListMetadata(ctx context.Context, client rest.Interface, ns string, query url.Values) (map[string]*release.Release, error) {
	latest := map[string]*release.Release{}
	seen := map[string]bool{}
	tokens := map[string]bool{}
	remaining := 32 << 20
	var rv string
	for page := 0; page < 100; page++ {
		req := client.Get().Namespace(ns).Resource("secrets").SetHeader("Accept", helmListAccept)
		for key := range query {
			req.Param(key, query.Get(key))
		}
		raw, err := req.DoRaw(ctx)
		if err != nil {
			return nil, err
		}
		remaining -= len(raw)
		if remaining < 0 {
			return nil, errHelmListLimit
		}
		var list struct {
			Kind, APIVersion string
			Metadata         struct {
				Continue, ResourceVersion string
				RemainingItemCount        *int64
			}
			Items []struct {
				Metadata struct {
					Name, Namespace string
					Labels          map[string]string
				}
			}
		}
		if json.Unmarshal(raw, &list) != nil || list.Kind != "PartialObjectMetadataList" || list.APIVersion != "meta.k8s.io/v1" || len(list.Items) > 100 {
			return nil, errHelmIncomplete
		}
		if page == 0 {
			rv = list.Metadata.ResourceVersion
		} else if list.Metadata.ResourceVersion != rv {
			return nil, errHelmIncomplete
		}
		for _, item := range list.Items {
			m := item.Metadata
			l := m.Labels
			name := l["name"]
			v := l["version"]
			status := common.Status(l["status"])
			rev, e := strconv.ParseUint(v, 10, 31)
			if m.Namespace != ns || l["owner"] != "helm" || !validPart(name) || len(name) > 53 || e != nil || rev == 0 || strconv.FormatUint(rev, 10) != v || m.Name != "sh.helm.release.v1."+name+".v"+v || !validHelmStatus(status) || seen[m.Name] {
				return nil, errHelmIncomplete
			}
			seen[m.Name] = true
			if prev := latest[name]; prev == nil || prev.Version < int(rev) {
				latest[name] = &release.Release{Name: name, Namespace: ns, Version: int(rev), Info: &release.Info{Status: status}}
			}
		}
		next := list.Metadata.Continue
		if next == "" {
			if n := list.Metadata.RemainingItemCount; n != nil && *n != 0 {
				return nil, errHelmIncomplete
			}
			return latest, nil
		}
		if len(next) > 8192 || tokens[next] {
			return nil, errHelmIncomplete
		}
		tokens[next] = true
		query.Set("continue", next)
	}
	return nil, errHelmListLimit
}
