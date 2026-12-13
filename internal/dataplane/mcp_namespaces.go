package dataplane

import (
	"context"
	"k8s.io/apimachinery/pkg/util/validation"
	"slices"
	"time"
)

// MCPNamespaces reports observations, not Kubernetes permissions. Only fall
// back to observed workload cells when there is no usable inventory.
func (m *manager) MCPNamespaces(ctx context.Context, name string, allowed func(string) bool) ([]string, string, bool, error) {
	names := []string{}
	m.mu.RLock()
	p := m.planes[name]
	m.mu.RUnlock()
	if p == nil || p.name != name || name == "" {
		return names, "missing", false, ctx.Err()
	}
	seen := map[string]bool{}
	scanned := 0
	truncated := false
	add := func(ns string, observed bool) bool {
		if ctx.Err() != nil {
			return false
		}
		if scanned >= mcpSignalScanLimit {
			truncated = true
			return false
		}
		scanned++
		if !observed || len(validation.IsDNS1123Label(ns)) != 0 || !allowed(ns) || seen[ns] {
			return true
		}
		seen[ns] = true
		names = append(names, ns)
		return true
	}
	source := "missing"
	if snap, ok := peekClusterSnapshot(&p.nsStore); ok && snap.Err == nil {
		meta := mcpSignalMeta(snap, time.Now(), p.currentPolicy().SnapshotTTL(ResourceKindNamespaces))
		source = "inventory:" + string(meta.Freshness)
		for _, item := range snap.Items {
			if !add(item.Name, true) {
				break
			}
		}
	} else {
		if visitMCPCells(&p.podsStore, add) && visitMCPCells(&p.depsStore, add) {
			visitMCPCells(&p.jobsStore, add)
		}
		if len(names) > 0 {
			source = "workload-cache"
		}
	}
	slices.Sort(names)
	if len(names) > 1000 {
		names = names[:1000]
		truncated = true
	}
	return names, source, truncated, ctx.Err()
}

func visitMCPCells[T any](store *namespacedSnapshotStore[Snapshot[T]], add func(string, bool) bool) bool {
	store.mu.RLock()
	defer store.mu.RUnlock()
	for ns, snap := range store.snaps {
		if !add(ns, snap.Err == nil && !snap.Meta.ObservedAt.IsZero()) {
			return false
		}
	}
	return true
}
