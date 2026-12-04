package localhistory

import (
	"fmt"
	"testing"
	"time"

	bolt "go.etcd.io/bbolt"
)

func TestTrendQuarterCompactionReopen(t *testing.T) {
	s, path := trendStore(t, 30)
	for _, sample := range []struct {
		minute   int
		severity string
	}{{2, "high"}, {8, "medium"}, {16, "high"}, {18, "low"}, {47, "medium"}, {37, "high"}} {
		b := trendFixture(epoch.Add(time.Duration(sample.minute)*time.Minute), TrendSignal{ID: "id", Severity: sample.severity, Node: TrendNodeKey("node", "uid")})
		b.FullProjection = true
		if err := s.AppendTrends(b); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err := OpenReal(path, 30)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := s.Close(); err != nil {
			t.Error(err)
		}
	}()
	q := TrendQuery{ResolutionMinutes: 15, Context: "synthetic-a", From: epoch, To: epoch.Add(time.Hour), AsOf: epoch.Add(48 * time.Minute)}
	r, err := s.QueryTrends(q)
	if err != nil {
		t.Fatal(err)
	}
	for _, chart := range [][]TrendSeries{r.Severity, r.Rules, r.Nodes, r.Namespaces} {
		if len(chart) != 1 {
			t.Fatal(chart)
		}
		p := chart[0].Points
		if len(p) != 4 || p[0].Counts == nil || p[0].Counts.Medium != 1 || p[0].ConfirmedChanges != 1 || p[1].Counts == nil || p[1].Counts.Low != 1 || p[1].ConfirmedChanges != 2 || p[2].Counts != nil || p[2].Reason != "no-sample" || p[3].Counts == nil || p[3].Counts.Medium != 1 || chart[0].TotalScore != 3 {
			t.Fatalf("unexpected quarter totals: %+v", chart)
		}
		for i, v := range p {
			if !v.At.Equal(epoch.Add(time.Duration(i) * trendQuarter)) {
				t.Fatal(v)
			}
		}
	}
	q.AsOf = epoch.Add(46 * time.Minute)
	r, err = s.QueryTrends(q)
	if err != nil || r.Severity[0].Points[3].Counts != nil {
		t.Fatal("future publication exposed", err)
	}
	q.ResolutionMinutes = 60
	q.AsOf = q.To
	r, err = s.QueryTrends(q)
	if err != nil || len(r.Severity[0].Points) != 1 || r.Severity[0].Points[0].ConfirmedChanges != 4 {
		t.Fatal("hourly compaction changed", r.Severity, err)
	}
}

func TestTrendQuarterBoundedStorageAndScale(t *testing.T) {
	s, _ := trendStore(t, 30)
	b := trendFixture(epoch, TrendSignal{ID: "id", Severity: "medium"})
	b.FullProjection = true
	// Exercise both bounds together: 100 accepted slots, each with 601 namespaces.
	for i := 0; i < 600; i++ {
		d := b.Domains[0]
		d.Namespace = fmt.Sprintf("tenant-%03d", i)
		b.Domains = append(b.Domains, d)
	}
	for i := 0; i < 100; i++ {
		b.At = epoch.Add(time.Duration(i)*trendQuarter + time.Minute)
		for j := range b.Domains {
			b.Domains[j].SourceAt = b.At
		}
		if err := s.AppendTrends(b); err != nil {
			t.Fatal(err)
		}
	}
	q := TrendQuery{Context: b.Context, ResolutionMinutes: 15, From: quarterStart(b.At), To: b.At.Truncate(trendQuarter).Add(trendQuarter), AsOf: b.At}
	r, err := s.QueryTrends(q)
	if err != nil {
		t.Fatal(err)
	}
	if len(r.Severity[0].Points) != 96 || r.Severity[0].Points[95].Counts == nil || r.Severity[0].Points[95].Counts.Medium != 601 || len(r.Namespaces) != 10 {
		t.Fatal(r.Severity, len(r.Namespaces))
	}
	if err := s.db.View(func(tx *bolt.Tx) error {
		c := tx.Bucket(trendBucket).Bucket(signalContextKey(b.Context))
		fine := c.Bucket(quartersKey)
		if fine.Stats().KeyN != 96 {
			t.Fatal(fine.Stats().KeyN)
		}
		k, _ := fine.Cursor().First()
		if number(k) != q.From.Unix() {
			t.Fatal("expiry boundary")
		}
		var size int64
		err := fine.ForEach(func(_, v []byte) error { size += int64(len(v)); return nil })
		if size != quarterBytes(c) {
			t.Fatal(size, quarterBytes(c))
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
	q.From = q.From.Add(-trendQuarter)
	if q.Validate() == nil {
		t.Fatal("accepted 97 points")
	}
	q.From = q.From.Add(trendQuarter + time.Minute)
	if q.Validate() == nil {
		t.Fatal("accepted unaligned bounds")
	}
	// With no further publication, old fine evidence must also disappear from reads.
	q.From = quarterStart(b.At)
	q.AsOf = b.At.Add(48 * time.Hour)
	r, err = s.QueryTrends(q)
	if err != nil || r.Severity[0].TotalScore != 0 {
		t.Fatal(err, r.Severity)
	}
	if err = s.pruneTrends(q.AsOf); err != nil {
		t.Fatal(err)
	}
	if err = s.db.View(func(tx *bolt.Tx) error {
		c := tx.Bucket(trendBucket).Bucket(signalContextKey(b.Context))
		if quarterBytes(c) != 0 || c.Bucket(quartersKey).Stats().KeyN != 0 || c.Bucket([]byte("hours")).Stats().KeyN != 25 {
			t.Fatal("fine expiry modified hourly retention")
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}
