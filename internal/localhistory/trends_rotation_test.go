package localhistory

import (
	bolt "go.etcd.io/bbolt"
	"slices"
	"testing"
	"time"
)

// Independently sum the actual retained payloads, including optional evidence.
func checkRotatedHours(t *testing.T, s *Store, name string, want ...int) (state int64, sizes map[int]int64) {
	t.Helper()
	sizes = map[int]int64{}
	if err := s.db.View(func(tx *bolt.Tx) error {
		root := tx.Bucket(trendBucket)
		var all int64
		err := root.ForEach(func(k, v []byte) error {
			if v != nil {
				return nil
			}
			b := root.Bucket(k)
			n := int64(len(b.Get([]byte("current"))))
			target := string(k) == string(signalContextKey(name))
			if target {
				state = n
			}
			var got []int
			err := b.Bucket([]byte("hours")).ForEach(func(key, v []byte) error {
				i := int((number(key) - epoch.Unix()) / 3600)
				n += int64(len(v))
				if target {
					got = append(got, i)
					sizes[i] = int64(len(v))
				}
				return nil
			})
			if err != nil {
				return err
			}
			if q := b.Bucket(quartersKey); q != nil {
				if err := q.ForEach(func(_, v []byte) error { n += int64(len(v)); return nil }); err != nil {
					return err
				}
			}
			if target && !slices.Equal(got, want) {
				t.Fatalf("hours %v, want %v", got, want)
			}
			subtotal, err := contextRetainedBytes(b)
			if err != nil {
				return err
			}
			if subtotal != n {
				t.Fatalf("subtotal %d, want %d", subtotal, n)
			}
			all += n
			return nil
		})
		if all != number(root.Get([]byte("bytes"))) {
			t.Fatalf("total %d, want %d", number(root.Get([]byte("bytes"))), all)
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if state == 0 {
		t.Fatal("missing current")
	}
	return
}

func TestTrendRotationAppendShrinkAndReopen(t *testing.T) {
	s, path := trendStore(t, 30)
	ref, _ := trendStore(t, 30)
	appendAt := func(store *Store, name string, at time.Time) {
		t.Helper()
		b := trendFixture(at, TrendSignal{ID: "id", Severity: "high"})
		b.Context = name
		if err := store.AppendTrends(b); err != nil {
			t.Fatal(err)
		}
	}
	for i := 0; i <= 4; i++ {
		at := epoch.Add(time.Duration(i) * time.Hour)
		appendAt(ref, "target", at)
		if i < 4 {
			appendAt(s, "target", at)
			appendAt(s, "unrelated", at)
		}
	}
	state, h := checkRotatedHours(t, ref, "target", 0, 1, 2, 3, 4)
	// Simulate the previous v1 writer (only the root counter existed).
	if err := s.db.Update(func(tx *bolt.Tx) error {
		return tx.Bucket(trendBucket).Bucket(signalContextKey("target")).Delete(contextBytesKey)
	}); err != nil {
		t.Fatal(err)
	}
	s.retainedLimit = state + h[3] + h[4]
	s.managedContext = "target"
	appendAt(s, "target", epoch.Add(2*time.Hour))
	checkRotatedHours(t, s, "target", 0, 1, 2, 3) // stale, even under pressure
	appendAt(s, "target", epoch.Add(4*time.Hour))
	checkRotatedHours(t, s, "target", 3, 4)
	checkRotatedHours(t, s, "unrelated", 0, 1, 2, 3)
	appendAt(s, "target", epoch.Add(4*time.Hour+time.Minute))
	state, h = checkRotatedHours(t, s, "target", 3, 4)
	s.retainedLimit = state + h[4]
	if err := s.pruneTrends(epoch.Add(5 * time.Hour)); err != nil {
		t.Fatal(err)
	}
	checkRotatedHours(t, s, "target", 4)
	checkRotatedHours(t, s, "unrelated", 0, 1, 2, 3)
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	opened, err := OpenReal(path, 30)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := opened.Close(); err != nil {
			t.Error(err)
		}
	}()
	checkRotatedHours(t, opened, "target", 4)
	checkRotatedHours(t, opened, "unrelated", 0, 1, 2, 3)
}
