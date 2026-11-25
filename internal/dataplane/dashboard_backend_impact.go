package dataplane

import (
	"fmt"
	"maps"
	"slices"
	"strings"

	"github.com/korex-labs/kview/v5/internal/kube/dto"
)

const routeSampleLimit = 5

// The LIST mapper already deduplicates exact (host,path,port,default) references.
// Retain the lexicographically first routes regardless of LIST order.
type routeImpact struct {
	total  int
	sample []string
}

func (r *routeImpact) offer(route string) {
	at, _ := slices.BinarySearch(r.sample, route)
	if at >= routeSampleLimit {
		return
	}
	r.sample = slices.Insert(r.sample, at, route)
	if len(r.sample) > routeSampleLimit {
		r.sample = r.sample[:routeSampleLimit]
	}
}
func (r *routeImpact) add(name string, b dto.IngressBackendReferenceDTO) {
	route := "default backend"
	if !b.Default {
		host := b.Host
		if host == "" {
			host = "*"
		}
		route = host + b.Path
	}
	r.total++
	r.offer(fmt.Sprintf("Ingress %s %s (port %s)", name, route, b.ServicePort))
}

// Policy must see each Ingress's own metadata before routes are folded into a
// Service issue. Group before history, suppression, counters and pagination.
func groupBackendIssues(items []ClusterDashboardSignal) []ClusterDashboardSignal {
	if !slices.ContainsFunc(items, func(s ClusterDashboardSignal) bool { return s.routeImpact != nil }) {
		return items
	}
	type key struct{ namespace, name string }
	type group struct {
		impact    routeImpact
		ingresses []string
		fallback  ClusterDashboardSignal
	}
	groups := map[key]*group{}
	out := make([]ClusterDashboardSignal, 0, len(items))
	causes := map[key]int{}
	for _, item := range items {
		if item.routeImpact == nil {
			if item.SignalType == "service_no_ready_endpoints" || item.SignalType == "service_no_matching_cached_pods" {
				causes[key{item.Namespace, item.Name}] = len(out)
			}
			out = append(out, item)
			continue
		}
		k := key{item.Namespace, item.backendService}
		g := groups[k]
		if g == nil {
			g = &group{fallback: item}
			groups[k] = g
		}
		g.ingresses = append(g.ingresses, item.Name)
		g.impact.total += item.routeImpact.total
		for _, r := range item.routeImpact.sample {
			g.impact.offer(r)
		}
	}
	keys := slices.SortedFunc(maps.Keys(groups), func(a, b key) int {
		if c := strings.Compare(a.namespace, b.namespace); c != 0 {
			return c
		}
		return strings.Compare(a.name, b.name)
	})
	for _, k := range keys {
		g := groups[k]
		i, ok := causes[k]
		if !ok {
			// Service rule disabled/excluded: retain the independently enabled
			// Ingress rule, anchored to its stable backend, not a sample route.
			src := g.fallback
			s := dashboardSignalItem(src.SignalType, "Service", k.namespace, k.name, src.Severity, src.Score, src.Reason, src.Confidence, "services")
			s.SignalPriority, s.ActualData, s.CalculatedData, s.HistoryKey = src.SignalPriority, src.ActualData, src.CalculatedData, src.HistoryKey
			i = len(out)
			out = append(out, s)
		}
		slices.Sort(g.ingresses)
		out[i].affectedIngresses = slices.Compact(g.ingresses)
		out[i].ActualData += fmt.Sprintf(" · %d affected routes (showing %d): %s", g.impact.total, len(g.impact.sample), strings.Join(g.impact.sample, "; "))
	}
	return out
}
