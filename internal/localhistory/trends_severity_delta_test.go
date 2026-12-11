package localhistory

import (
	"bytes"
	bolt "go.etcd.io/bbolt"
	"testing"
	"time"
)

func TestTrendDirectionalNodeMembership(t *testing.T) {
	oldNode, newNode := TrendNodeKey("worker-a", "uid-a"), TrendNodeKey("worker-b", "uid-b")
	for _, severity := range []string{"high", "low"} {
		t.Run(severity, func(t *testing.T) {
			s, _ := trendStore(t, 30)
			for i, signal := range []TrendSignal{{ID: "stable", Severity: "low", Node: oldNode}, {ID: "stable", Severity: severity, Node: newNode}} {
				if err := s.AppendTrends(trendFixture(epoch.Add(time.Duration(i)*time.Hour+time.Minute), signal)); err != nil {
					t.Fatal(err)
				}
			}
			out, err := s.QueryTrends(TrendQuery{Context: "synthetic-a", From: epoch, To: epoch.Add(2 * time.Hour), AsOf: epoch.Add(2 * time.Hour), NodesMode: "custom", Nodes: []string{oldNode, newNode}})
			if err != nil {
				t.Fatal(err)
			}
			if len(out.Nodes) != 2 {
				t.Fatal("missing selected nodes")
			}
			for _, series := range out.Nodes {
				want := DirectionalDelta{}
				if severity == "high" {
					if series.Key == oldNode {
						want.Removed.Low = 1
					} else {
						want.Added.High = 1
					}
				}
				if got := series.Points[1].DirectionalDelta; got == nil || *got != want {
					t.Fatalf("node %s: got %+v want %+v", series.Key, got, want)
				}
			}
		})
	}
}

func TestTrendSeverityDelta(t *testing.T) {
	for _, name := range []string{"observed", "mixed-legacy"} {
		t.Run(name, func(t *testing.T) {
			s, path := trendStore(t, 30)
			appendAt := func(minute int, signals ...TrendSignal) {
				t.Helper()
				b := trendFixture(epoch.Add(time.Duration(minute)*time.Minute), signals...)
				b.FullProjection = true
				b.Domains[0].SourceStatus = "available"
				if err := s.AppendTrends(b); err != nil {
					t.Fatal(err)
				}
			}
			query := func(res int) []TrendPoint {
				t.Helper()
				out, err := s.QueryTrends(TrendQuery{Context: "synthetic-a", From: epoch, To: epoch.Add(3 * time.Hour), AsOf: epoch.Add(3 * time.Hour), ResolutionMinutes: res})
				if err != nil {
					t.Fatal(err)
				}
				return out.Severity[0].Points
			}
			check := func(p TrendPoint, want *SeverityDelta, changes, first int) {
				t.Helper()
				if p.ConfirmedChanges != changes || p.FirstSeen != first || (want == nil) != (p.SeverityDelta == nil) {
					t.Fatalf("unexpected point %+v, want delta %+v and %d+%d", p, want, changes, first)
				}
				if want != nil {
					v := *p.SeverityDelta
					if v != *want || v.High+v.Medium+v.Low != p.ConfirmedChanges+p.FirstSeen {
						t.Fatalf("delta %+v want %+v for point %+v", v, *want, p)
					}
				}
			}
			node := TrendNodeKey("worker", "uid")
			a := TrendSignal{ID: "a", Severity: "low", Node: node}
			b := TrendSignal{ID: "b", Severity: "medium", Node: node}
			c := TrendSignal{ID: "c", Severity: "low", Node: node}
			appendAt(1, a, b)
			check(query(15)[0], &SeverityDelta{Medium: 1, Low: 1}, 0, 2)
			if name == "mixed-legacy" {
				// Remove the optional field without changing either bucket's byte accounting.
				if err := s.db.Update(func(tx *bolt.Tx) error {
					root := tx.Bucket(trendBucket).Bucket(signalContextKey("synthetic-a"))
					for _, key := range [][]byte{[]byte("hours"), quartersKey} {
						h := root.Bucket(key)
						k := stamp(epoch.Unix())
						raw := h.Get(k)
						field := []byte(`"severityDelta":{"high":0,"medium":1,"low":1},`)
						if bytes.Count(raw, field) != 1 {
							t.Fatal("expected one attributed severity point")
						}
						raw = bytes.ReplaceAll(raw, []byte(`"directionalDelta"`), []byte(`"legacyFieldValue"`))
						if err := h.Put(k, bytes.Replace(raw, field, bytes.Repeat([]byte(" "), len(field)), 1)); err != nil {
							return err
						}
					}
					return nil
				}); err != nil {
					t.Fatal(err)
				}
				check(query(60)[0], nil, 0, 2)
			}
			a.Severity = "high"
			appendAt(7, a, b)  // same two active identities; one severity shift
			appendAt(18, a, c) // one medium resolution and one low arrival
			appendAt(65, a, c) // observed zero
			if err := s.Close(); err != nil {
				t.Fatal(err)
			}
			var err error
			s, err = OpenReal(path, 30)
			if err != nil {
				t.Fatal(err)
			}
			defer func() {
				if err := s.Close(); err != nil {
					t.Error(err)
				}
			}()
			// Exercise the real selected-series query after reopen, including the
			// non-severity cards (which subtract internal reclassifications).
			discovery := SeverityDelta{Low: 1, Medium: 1}
			for _, res := range []int{15, 60} {
				out, err := s.QueryTrends(TrendQuery{Context: "synthetic-a", From: epoch, To: epoch.Add(3 * time.Hour), AsOf: epoch.Add(3 * time.Hour), ResolutionMinutes: res})
				if err != nil {
					t.Fatal(err)
				}
				for _, series := range [][]TrendSeries{out.Severity, out.Rules, out.Nodes, out.Namespaces} {
					if len(series) != 1 {
						t.Fatalf("missing group at %d: %+v", res, series)
					}
					points := series[0].Points
					want := DirectionalDelta{Added: SeverityDelta{High: 1}, Removed: SeverityDelta{Low: 1}, FirstSeen: discovery, Reclassified: 1}
					if res == 60 {
						want.Added.Low++
						want.Removed.Medium++
					} else {
						peer := DirectionalDelta{Added: SeverityDelta{Low: 1}, Removed: SeverityDelta{Medium: 1}}
						if got := points[1].DirectionalDelta; got == nil || *got != peer {
							t.Fatalf("replacement: %+v want %+v", got, peer)
						}
					}
					got := points[0].DirectionalDelta
					if name == "mixed-legacy" {
						if got != nil {
							t.Fatalf("fabricated mixed-prefix direction: %+v", got)
						}
					} else if got == nil || *got != want {
						t.Fatalf("%d %s: got %+v want %+v", res, series[0].Key, got, want)
					}
					if got := points[60/res].DirectionalDelta; got == nil || *got != (DirectionalDelta{}) {
						t.Fatalf("missing observed zero: %+v", got)
					}
					if points[120/res].DirectionalDelta != nil {
						t.Fatal("fabricated carry or missing direction")
					}
				}
			}
			qs, hs := query(15), query(60)
			qw := &SeverityDelta{High: 1, Medium: 1, Low: 1}
			hw := &SeverityDelta{High: 1, Medium: 2, Low: 2}
			if name == "mixed-legacy" {
				qw = nil
				hw = nil
			}
			check(qs[0], qw, 1, 2)
			check(qs[1], &SeverityDelta{Medium: 1, Low: 1}, 2, 0)
			check(hs[0], hw, 3, 2)
			check(hs[1], &SeverityDelta{}, 0, 0)
			check(hs[2], nil, 0, 0)
			if !hs[2].CarriedForward {
				t.Fatal("expected carry")
			}
			if err := s.pruneTrends(epoch.Add(32 * 24 * time.Hour)); err != nil {
				t.Fatal(err)
			}
			check(query(15)[0], nil, 0, 0)
			check(query(60)[0], nil, 0, 0)
		})
	}
}
