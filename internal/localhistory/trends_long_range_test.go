package localhistory

import (
	"encoding/json"
	"errors"
	"fmt"
	"testing"
	"time"

	bolt "go.etcd.io/bbolt"
)

func longRangeNamespace(i int) string { return fmt.Sprintf("ns-%03d", i) }

// Install ordinary current/hour documents in a disposable store. Query tests need
// many merged hours, not the thousands of collector updates that produced them.
func longRangeStore(t *testing.T, days, records, namespaces int) (*Store, TrendQuery) {
	t.Helper()
	s, _ := trendStore(t, max(30, days))
	from := epoch.Truncate(time.Hour)
	hours := days * 24
	to := from.Add(time.Duration(hours) * time.Hour)
	batch := trendFixture(to.Add(-time.Hour))
	current, err := json.Marshal(batch)
	if err != nil {
		t.Fatal(err)
	}
	err = s.db.Update(func(tx *bolt.Tx) error {
		root := tx.Bucket(trendBucket)
		b, err := root.CreateBucket(signalContextKey(batch.Context))
		if err != nil {
			return err
		}
		h, err := b.CreateBucket([]byte("hours"))
		if err != nil {
			return err
		}
		if err := b.Put([]byte("current"), current); err != nil {
			return err
		}
		retained := len(current)
		for r := 0; r < records; r++ {
			at := from.Add(time.Duration(r*(hours-1)/(records-1)) * time.Hour)
			hour := TrendHour{At: at, Epoch: batch.Epoch, Policy: batch.Policy}
			point := func(low, changes int) TrendPoint {
				return TrendPoint{At: at, SampleAt: at, SourceAt: at, Counts: &TrendCounts{Low: low, Changes: changes}, ConfirmedChanges: changes, Coverage: "complete", ChangesCoverage: "complete"}
			}
			var total, transitions int
			for i := 0; i < namespaces; i++ {
				key := longRangeNamespace(i)
				low, changes := 1, 0
				if i < 10 {
					low = 12 - i
				}
				if i >= namespaces-10 && r == records-1 {
					changes = i - (namespaces - 11)
				}
				hour.Groups = append(hour.Groups, TrendGroup{Kind: "namespaces", Key: key, Label: key, TrendPoint: point(low, changes)})
				total += low
				transitions += changes
			}
			hour.Groups = append(hour.Groups, TrendGroup{Kind: "severity", Key: "all", Label: "all", TrendPoint: point(total, transitions)})
			data, err := json.Marshal(hour)
			if err != nil {
				return err
			}
			retained += len(data)
			if len(hour.Groups) > TrendMaxGroups || len(data) > trendHourMaxBytes || retained > trendRetainedMaxBytes {
				return fmt.Errorf("fixture exceeds storage admission: groups=%d hour=%d retained=%d", len(hour.Groups), len(data), retained)
			}
			if err := h.Put(stamp(at.Unix()), data); err != nil {
				return err
			}
		}
		return root.Put([]byte("bytes"), stamp(int64(retained)))
	})
	if err != nil {
		t.Fatal(err)
	}
	return s, TrendQuery{Context: batch.Context, From: from, To: to, AsOf: to}
}

func TestTrendLongRangeSparseWindows(t *testing.T) {
	// Even ignoring identity strings and decode scratch, 86 * 512 groups
	// charged at the old 768 bytes/group exceeded the 32 MiB query budget.
	const records, namespaces = 86, 512
	for _, days := range []int{7, 30} {
		t.Run(fmt.Sprintf("%dd", days), func(t *testing.T) {
			s, base := longRangeStore(t, days, records, namespaces)
			hours := days * 24
			for _, mode := range []string{"custom", "topSignals10", "topChanges10"} {
				t.Run(mode, func(t *testing.T) {
					q := base
					q.NamespacesMode = mode
					if mode == "custom" {
						q.Namespaces = []string{longRangeNamespace(123), "absent"}
					}
					out, err := s.QueryTrends(q)
					if err != nil {
						t.Fatal(err)
					}
					if out.Catalog.Truncated || len(out.Catalog.Namespaces) != namespaces || out.Diagnostics.RetainedHours != records {
						t.Fatalf("catalog=%d truncated=%t retained hours=%d", len(out.Catalog.Namespaces), out.Catalog.Truncated, out.Diagnostics.RetainedHours)
					}
					for i, opt := range out.Catalog.Namespaces {
						if opt.Key != longRangeNamespace(i) || opt.Label != opt.Key {
							t.Fatalf("catalog[%d]=%+v", i, opt)
						}
					}
					want := 10
					if mode == "custom" {
						want = 2
					}
					if len(out.Namespaces) != want {
						t.Fatalf("returned %d series, want %d", len(out.Namespaces), want)
					}
					for i, series := range out.Namespaces {
						key, low, changes := longRangeNamespace(i), 12-i, 0
						switch mode {
						case "topChanges10":
							key, low, changes = longRangeNamespace(namespaces-1-i), 1, 10-i
						case "custom":
							key, low = q.Namespaces[i], 1-i
						}
						if series.Key != key || series.TotalScore != low*hours || series.ChangesScore != changes || len(series.Points) != hours {
							t.Fatalf("rank %d: key=%s total=%d changes=%d points=%d", i, series.Key, series.TotalScore, series.ChangesScore, len(series.Points))
						}
						lastRecord := 0
						for j, pt := range series.Points {
							if !pt.At.Equal(q.From.Add(time.Duration(j) * time.Hour)) {
								t.Fatalf("%s hour %d timestamp=%v", key, j, pt.At)
							}
							if key == "absent" {
								if pt.Counts != nil || pt.Coverage != "unknown" {
									t.Fatalf("absent hour %d: %+v", j, pt)
								}
								continue
							}
							if lastRecord+1 < records && j == (lastRecord+1)*(hours-1)/(records-1) {
								lastRecord++
							}
							sampleHour := lastRecord * (hours - 1) / (records - 1)
							wantChanges := 0
							if j == hours-1 {
								wantChanges = changes
							}
							if pt.Counts == nil || pt.Counts.Low != low || pt.ConfirmedChanges != wantChanges || pt.CarriedForward != (sampleHour != j) || !pt.SampleAt.Equal(q.From.Add(time.Duration(sampleHour)*time.Hour)) {
								t.Fatalf("%s hour %d: %+v", key, j, pt)
							}
						}
					}
				})
			}
		})
	}
}

func TestTrendLongRangeOutputBudget(t *testing.T) {
	// Two small input records, but a legal 90-day request for every custom
	// slot plus severity would materialize 61 * 2160 hourly points.
	s, q := longRangeStore(t, 90, 2, 20)
	q.RulesMode, q.NodesMode, q.NamespacesMode = "custom", "custom", "custom"
	for i := 0; i < TrendMaxSelections; i++ {
		q.Rules = append(q.Rules, fmt.Sprintf("rule-%02d", i))
		q.Nodes = append(q.Nodes, TrendNodeKey(fmt.Sprintf("node-%02d", i), fmt.Sprintf("uid-%02d", i)))
		q.Namespaces = append(q.Namespaces, longRangeNamespace(i))
	}
	if _, err := s.QueryTrends(q); !errors.Is(err, ErrTrendQueryLimit) {
		t.Fatalf("large selected output: got %v, want ErrTrendQueryLimit", err)
	}
	q.To = q.From.Add(24 * time.Hour)
	if _, err := s.QueryTrends(q); err != nil {
		t.Fatalf("same selections in a short window: %v", err)
	}
}
