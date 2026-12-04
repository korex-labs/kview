package localhistory

import (
	"bytes"
	"errors"
	"time"

	bolt "go.etcd.io/bbolt"
)

var contextBytesKey = []byte("bytes")

func (s *Store) trendBudget() int64 {
	if s.retainedLimit != 0 {
		return s.retainedLimit
	}
	return trendRetainedMaxBytes
}

// A v1 context may predate subtotals. Derive its initial count without
// decoding hourly documents; its next successful append persists the subtotal.
func contextRetainedBytes(b *bolt.Bucket) (int64, error) {
	if raw := b.Get(contextBytesKey); raw != nil {
		if len(raw) != 8 || number(raw) < 0 {
			return 0, gate("retained_accounting", errors.New("invalid trend accounting"))
		}
		return number(raw), nil
	}
	total := int64(len(b.Get([]byte("current")))) + quarterBytes(b)
	if h := b.Bucket([]byte("hours")); h != nil {
		err := h.ForEach(func(_, v []byte) error { total += int64(len(v)); return nil })
		return total, err
	}
	return total, nil
}

func putContextBytes(root, b *bolt.Bucket, old, next int64) error {
	total := number(root.Get([]byte("bytes")))
	if old > total || next < 0 {
		return gate("retained_accounting", errors.New("invalid trend accounting"))
	}
	if err := b.Put(contextBytesKey, stamp(next)); err != nil {
		return err
	}
	return root.Put([]byte("bytes"), stamp(total-old+next))
}

// Only older hourly payloads are disposable. Reposition after each deletion:
// cursor.Next following Delete can skip the successor. The caller decides if
// the protected state fits and commits or rolls back this entire transaction.
func rotatePriorHours(h *bolt.Bucket, protected []byte, retained, limit int64) (int64, error) {
	if retained <= limit {
		return retained, nil
	}
	c := h.Cursor()
	for retained > limit {
		k, v := c.First()
		if k == nil || bytes.Compare(k, protected) >= 0 {
			break
		}
		retained -= int64(len(v))
		if err := c.Delete(); err != nil {
			return 0, err
		}
	}
	return retained, nil
}

// Apply a reduced policy before the worker starts, even without new samples.
func (s *Store) applyTrendBudget(name string) error {
	return s.db.Update(func(tx *bolt.Tx) error {
		root := tx.Bucket(trendBucket)
		if name != "" {
			return s.rotateContext(root, root.Bucket(signalContextKey(name)))
		}
		// Do not change the root accounting key while its cursor is active.
		var contexts []*bolt.Bucket
		if err := root.ForEach(func(k, v []byte) error {
			if v == nil {
				contexts = append(contexts, root.Bucket(k))
			}
			return nil
		}); err != nil {
			return err
		}
		for _, b := range contexts {
			if err := s.rotateContext(root, b); err != nil {
				return err
			}
		}
		return nil
	})
}
func (s *Store) rotateContext(root, b *bolt.Bucket) error {
	if b == nil {
		return nil
	}
	prev, err := contextRetainedBytes(b)
	if err != nil || prev <= s.trendBudget() {
		return err
	}
	h := b.Bucket([]byte("hours"))
	if h == nil {
		return capacity("retained_bytes", "trend retained byte cap", prev, s.trendBudget())
	}
	latest, _ := h.Cursor().Last()
	canonical := prev - quarterBytes(b)
	fine, err := trimQuarters(b, time.Time{}, max(0, s.trendBudget()-canonical))
	if err != nil {
		return err
	}
	next, err := rotatePriorHours(h, bytes.Clone(latest), canonical+fine, s.trendBudget())
	if err != nil {
		return err
	}
	if next > s.trendBudget() {
		return capacity("retained_bytes", "trend retained byte cap", next, s.trendBudget())
	}
	return putContextBytes(root, b, prev, next)
}
