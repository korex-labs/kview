package dataplane

import (
	"net/url"
	"testing"

	"github.com/korex-labs/kview/v5/internal/localhistory"
)

func TestDashboardExactHistoryNodeFilter(t *testing.T) {
	key := localhistory.TrendNodeKey("worker", "current-uid")
	filter := "node:" + url.QueryEscape(key)
	p := canonicalDashboardProjection{
		nodes:     map[string]string{"worker": key, "worker-2": localhistory.TrendNodeKey("worker-2", "another-uid")},
		placement: map[string]string{canonicalKey("a", "Pod", "web"): "worker", canonicalKey("b", "Pod", "web"): "worker-2"},
		items: []ClusterDashboardSignal{
			{Kind: "Node", Name: "worker", Scope: "cluster", Severity: "high"},
			{Kind: "Pod", Name: "web", Namespace: "a", Severity: "medium"},
			{Kind: "Pod", Name: "web", Namespace: "b", Severity: "medium"},
			{Kind: "Pod", Name: "worker", Namespace: "b", Severity: "high"},
			{Kind: "Service", Name: "web", Namespace: "a", Reason: "worker", Severity: "high"},
		},
	}
	for _, tc := range []struct {
		filter string
		total  int
	}{
		{filter, 2}, {filter + ",medium", 1}, {filter + ",namespace:b", 0},
		{"node:" + url.QueryEscape(localhistory.TrendNodeKey("worker", "retired-uid")), 0}, {"node:worker", 0}, {"node:", 0},
	} {
		got := p.dashboardSummary(1, ClusterDashboardListOptions{SignalsFilter: tc.filter, SignalsCombined: true, SignalsLimit: 1})
		if got.ItemsTotal != tc.total || len(got.Items) != min(1, tc.total) || got.Total != len(p.items) {
			t.Fatalf("filter %q: total %d, page %v, global %d", tc.filter, got.ItemsTotal, got.Items, got.Total)
		}
		if tc.total == 1 && (got.Items[0].Namespace != "a" || got.Items[0].Name != "web") {
			t.Fatalf("wrong hosted Pod: %+v", got.Items)
		}
	}
}
