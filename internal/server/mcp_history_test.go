package server

import (
	"context"
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/korex-labs/kview/v5/internal/localhistory"
)

type mcpHistorySource struct{ trendHTTPSource }

func (s *mcpHistorySource) HistoryPublicationBatch(ctx context.Context, event localhistory.Publication, at time.Time) localhistory.TrendBatch {
	b := s.trendHTTPSource.HistoryPublicationBatch(ctx, event, at)
	b.Domains = append(b.Domains,
		localhistory.TrendDomain{Namespace: "team", Rule: "private-rule", SourceAt: at, Complete: true,
			Signals: []localhistory.TrendSignal{{ID: "private-id", IdentityKnown: true, Severity: "medium", Node: localhistory.TrendNodeKey("private-node", "private-uid")}}},
		localhistory.TrendDomain{Namespace: "team-other", Rule: "private-rule", SourceAt: at, Complete: true,
			Signals: []localhistory.TrendSignal{{ID: "other-id", IdentityKnown: true, Severity: "low"}}},
		localhistory.TrendDomain{Namespace: "empty", Rule: "private-rule", SourceAt: at, Complete: true},
	)
	b.Diagnostics.Reasons["private-message"] = 1
	return b
}

func TestMCPSignalHistoryNamespaceOnly(t *testing.T) {
	ctx := context.Background()
	source := &mcpHistorySource{}
	c, err := localhistory.StartManaged(ctx, localhistory.Config{
		Enabled: true, SignalEpoch: "private-epoch", QueryContext: "private-context",
		Directory: filepath.Join(t.TempDir(), "history"), RetentionDays: 30,
	}, source)
	if err != nil {
		t.Fatal(err)
	}
	s := &Server{historyCollectors: map[string]*localhistory.Collector{"private-context": c, "wrong": c}}
	defer c.Close()
	deadline := time.Now().Add(5 * time.Second)
	for c.Status().LastSuccess.IsZero() {
		if time.Now().After(deadline) {
			t.Fatal("synthetic history not published")
		}
		time.Sleep(time.Millisecond)
	}
	calls := source.calls.Load()
	canceled, cancel := context.WithCancel(ctx)
	cancel()
	if s.mcpSignalHistory(canceled, "private-context", "team") != nil || s.mcpSignalHistory(ctx, "private-context", "*") != nil {
		t.Fatal("canceled or wildcard query accepted")
	}
	if s.mcpSignalHistory(ctx, "wrong", "team") != nil {
		t.Fatal("collector context mismatch accepted")
	}
	for _, ns := range []string{"team", "empty", "unobserved"} {
		result := s.mcpSignalHistory(ctx, "private-context", ns)
		if result == nil || result["isError"] != nil {
			t.Fatalf("expected history for %s", ns)
		}
		text := result["content"].([]any)[0].(mcpObject)["text"].(string)
		for _, forbidden := range []string{"private-", "team-other", "other-id", "worker", "node_resource_pressure", "detail-only", "policy"} {
			if strings.Contains(text, forbidden) {
				t.Fatal("history disclosed non-projected metadata")
			}
		}
		var got struct {
			Namespace         string
			AsOf              time.Time
			ResolutionMinutes int
			Points            []struct {
				At             time.Time
				Coverage       string
				Counts         *struct{ High, Medium, Low int }
				CarriedForward bool
			}
		}
		dec := json.NewDecoder(strings.NewReader(text))
		dec.DisallowUnknownFields()
		if err := dec.Decode(&got); err != nil || got.Namespace != ns || got.ResolutionMinutes != 60 || len(got.Points) != 24 || got.AsOf.Before(c.Status().LastSuccess) || got.AsOf.After(time.Now()) {
			t.Fatal("invalid history envelope")
		}
		for i, p := range got.Points {
			if !p.At.Equal(got.AsOf.Truncate(time.Hour).Add(time.Duration(i-23) * time.Hour)) {
				t.Fatal("unexpected hourly boundary")
			}
			if ns == "unobserved" || p.At.Add(time.Hour).Before(c.Status().LastSuccess) {
				if p.Counts != nil || p.Coverage != "unknown" {
					t.Fatal("unknown hour presented as observed")
				}
				continue
			}
			want := 0
			if ns == "team" {
				want = 1
			}
			if p.Counts == nil || p.Counts.High != 0 || p.Counts.Medium != want || p.Counts.Low != 0 || p.Coverage != "partial" {
				t.Fatal("wrong namespace counts or coverage")
			}
		}
	}
	if source.calls.Load() != calls {
		t.Fatal("history read requested fresh data")
	}
}

func TestMCPSignalHistoryUnavailable(t *testing.T) {
	s := &Server{}
	if s.mcpSignalHistory(context.Background(), "missing", "team") != nil || s.historyCollectors != nil {
		t.Fatal("missing collector must not be initialized")
	}
	s.historyCollectors = map[string]*localhistory.Collector{"disabled": {}}
	if s.mcpSignalHistory(context.Background(), "disabled", "team") != nil {
		t.Fatal("unavailable history must fail closed")
	}
}
