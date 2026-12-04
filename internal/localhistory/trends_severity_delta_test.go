package localhistory

import (
	"bytes"
	bolt "go.etcd.io/bbolt"
	"testing"
	"time"
)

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
			a := TrendSignal{ID: "a", Severity: "low"}
			b := TrendSignal{ID: "b", Severity: "medium"}
			c := TrendSignal{ID: "c", Severity: "low"}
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
