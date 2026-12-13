package server

import (
	"context"
	"time"

	"github.com/korex-labs/kview/v5/internal/localhistory"
	"k8s.io/apimachinery/pkg/util/validation"
)

// mcpSignalHistory reads only the existing collector for an authorized pair.
func (s *Server) mcpSignalHistory(ctx context.Context, name, ns string) mcpObject {
	if s == nil || name == "" || len(validation.IsDNS1123Label(ns)) != 0 || ctx.Err() != nil {
		return nil
	}
	s.historyMu.RLock()
	defer s.historyMu.RUnlock()
	h := s.historyForContext(name)
	if s.historyClosed || h == nil || !h.SignalsEnabled(name) || ctx.Err() != nil {
		return nil
	}

	// Include the current partial hour, bounded by the same instant as the query.
	asOf := time.Now().UTC()
	to := asOf.Truncate(time.Hour).Add(time.Hour)
	from := to.Add(-24 * time.Hour)
	out, err := h.QueryTrendsContext(ctx, localhistory.TrendQuery{
		Context: name, From: from, To: to, AsOf: asOf, ResolutionMinutes: 60,
		RulesMode: "custom", NodesMode: "custom", NamespacesMode: "custom", Namespaces: []string{ns},
	})
	if err != nil || ctx.Err() != nil || out.Context != name || !out.AsOf.Equal(asOf) ||
		len(out.Namespaces) != 1 || out.Namespaces[0].Key != ns || len(out.Namespaces[0].Points) != 24 {
		return nil
	}

	// Even a custom query includes global series, catalog and diagnostics. Never
	// serialize the response or its nested types directly.
	points := make([]mcpObject, 24)
	for i, p := range out.Namespaces[0].Points {
		at := from.Add(time.Duration(i) * time.Hour)
		if !p.At.Equal(at) || p.SampleAt.After(asOf) || p.SourceAt.After(asOf) {
			return nil
		}
		point := mcpObject{"at": at, "coverage": "unknown", "counts": nil}
		if c := p.Counts; c != nil {
			if (p.Coverage != "complete" && p.Coverage != "partial") || c.High < 0 || c.Medium < 0 || c.Low < 0 {
				return nil
			}
			point["coverage"] = p.Coverage
			point["carriedForward"] = p.CarriedForward
			point["counts"] = mcpObject{"high": c.High, "medium": c.Medium, "low": c.Low}
		}
		points[i] = point
	}
	return mcpText(mcpObject{"namespace": ns, "asOf": asOf, "resolutionMinutes": 60, "points": points})
}
