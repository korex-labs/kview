package console

import (
	"context"
	"errors"
	"maps"
	"slices"
	"strings"
	"time"

	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/util/validation"
	"k8s.io/client-go/discovery"
	"k8s.io/client-go/discovery/cached/memory"
	"k8s.io/client-go/rest"
)

func (s *requestScope) client(ctx context.Context, cfg *rest.Config, namespace string) (getter, error) {
	pinned, err := s.pin(ctx, cfg)
	if err != nil {
		return getter{}, err
	}
	d, err := discovery.NewDiscoveryClientForConfig(pinned)
	if err != nil {
		return getter{}, errors.New("cannot initialize cluster client: check the selected context's TLS settings and credential provider")
	}
	return getter{pinned, memory.NewMemCacheClient(d), namespace}, nil
}

// Collect metadata, never instances. A partial discovery result may authorize
// only routes actually advertised by groups that answered successfully.
func (s *requestScope) discover(g getter) ([]string, error) {
	_, lists, err := g.disc.ServerGroupsAndResources()
	if err != nil && (!discovery.IsGroupDiscoveryFailedError(err) || len(lists) == 0) {
		return nil, err
	}
	routes := map[string]bool{}
	names := map[string]bool{}
	for _, list := range lists {
		if list == nil {
			continue
		}
		gv, err := schema.ParseGroupVersion(list.GroupVersion)
		if err != nil || !validPart(gv.Version) {
			continue
		}
		prefix := "api/v1/"
		if gv.Group != "" {
			if !validPart(gv.Group) || strings.HasPrefix(gv.Group, "subresources.") || gv.Group == "authentication.k8s.io" || gv.Group == "authorization.k8s.io" || gv.Group == "external.metrics.k8s.io" || gv.Group == "custom.metrics.k8s.io" {
				continue
			}
			prefix = "apis/" + gv.String() + "/"
		} else if gv.Version != "v1" {
			continue
		}
		for _, r := range list.APIResources {
			if len(validation.IsDNS1035Label(r.Name)) != 0 || !slices.Contains(r.Verbs, "list") || !slices.Contains(r.Verbs, "get") || slices.Contains(r.Verbs, "connect") || reservedResource(r.Name) {
				continue
			}
			routes[prefix+r.Name] = r.Namespaced
			for _, alias := range append([]string{r.Name, r.SingularName, strings.ToLower(r.Kind)}, r.ShortNames...) {
				if !validPart(alias) {
					continue
				}
				names[alias] = true
				if gv.Group != "" {
					names[alias+"."+gv.Group] = true
				}
			}
			if (s.command == "resources" || s.command == "names") && len(names) > 8192 {
				return nil, errors.New("discovery catalog exceeds limit")
			}
		}
	}
	s.routes = routes
	return slices.Sorted(maps.Keys(names)), nil
}

// These names include legacy URL dispatch prefixes and virtual connect/review
// endpoints. Never promote them to ordinary routes, regardless of advertised verbs.
func reservedResource(name string) bool {
	switch name {
	case "proxy", "redirect", "watch", "exec", "attach", "portforward", "log", "logs", "status", "finalize", "binding", "bindings", "connect", "token", "tokenreviews", "subjectaccessreviews":
		return true
	}
	return false
}

func Resources(ctx context.Context, cfg *rest.Config) ([]string, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	s := requestScope{command: "resources"}
	g, err := s.client(ctx, cfg, "")
	if err != nil {
		return nil, err
	}
	names, err := s.discover(g)
	if reason := s.reason.Load(); reason != nil {
		return nil, *reason
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	return names, err
}
