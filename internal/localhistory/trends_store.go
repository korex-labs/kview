package localhistory

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"time"

	bolt "go.etcd.io/bbolt"
)

var trendBucket = []byte("signal-trends-v1")

const trendStateMaxBytes = 8 << 20
const trendHourMaxBytes = 2 << 20
const trendRetainedMaxBytes = DefaultMaxRetainedMiB << 20

// Account conservatively for strings, structs and query indexes, not just JSON.
const trendQueryMemoryBudget = 32 << 20

// ErrTrendQueryLimit is a bounded-query rejection, not a storage failure.
var ErrTrendQueryLimit = errors.New("trend query memory cap: narrow the range")

func signalContextKey(name string) []byte { b, _ := json.Marshal([]string{name}); return b }

func decodeTrend(v []byte, out any, limit int) error {
	if len(v) > limit {
		return capacity("decode_bytes", "trend payload cap", int64(len(v)), int64(limit))
	}
	if len(v) == 0 {
		return nil
	}
	if err := json.Unmarshal(v, out); err != nil {
		return gate("decode_payload", err)
	}
	return nil
}

// Prune commits independently of admission, so a full store can recover. No old
// bucket is touched; logical accounting includes current compact evidence + hours.
func (s *Store) pruneTrends(at time.Time) error {
	if err := s.expireTrends(at); err != nil {
		return err
	}
	return s.applyTrendBudget(s.managedContext)
}
func (s *Store) expireTrends(at time.Time) error {
	return s.db.Update(func(tx *bolt.Tx) error {
		root := tx.Bucket(trendBucket)
		if root == nil {
			return gate("store_schema", errors.New("trends unavailable"))
		}
		retained := number(root.Get([]byte("bytes")))
		returnErr := root.ForEach(func(k, v []byte) error {
			if v != nil {
				return nil
			}
			b := root.Bucket(k)
			h := b.Bucket([]byte("hours"))
			if h == nil {
				return nil
			}
			cutoff := stamp(at.Add(-time.Duration(s.retention) * 24 * time.Hour).Truncate(time.Hour).Unix())
			before := retained
			c := h.Cursor()
			for key, value := c.First(); key != nil && bytes.Compare(key, cutoff) < 0; key, value = c.First() {
				retained -= int64(len(value))
				if e := c.Delete(); e != nil {
					return e
				}
			}
			var old TrendBatch
			if e := decodeState(b.Get([]byte("current")), &old); e != nil {
				return e
			}
			cut := at.Add(-time.Duration(s.retention) * 24 * time.Hour)
			observationsExpired := false
			kept := old.Domains[:0]
			for _, d := range old.Domains {
				if d.LastComplete != nil && d.LastComplete.At.Before(cut) {
					d.LastComplete = nil
					observationsExpired = true
				}
				if !d.ComparisonLostAt.IsZero() && d.ComparisonLostAt.Before(cut) {
					d.ComparisonLostAt = time.Time{}
					observationsExpired = true
				}
				if !d.ComparisonLostAt.IsZero() || d.LastComplete != nil || (!d.SourceAt.IsZero() && !d.SourceAt.Before(cut)) {
					kept = append(kept, d)
				}
			}
			for ns, obs := range old.PodObservations {
				if obs == nil || obs.At.Before(cut) {
					delete(old.PodObservations, ns)
					observationsExpired = true
				} else if obs.FirstRetainedGap != nil && obs.FirstRetainedGap.At.Before(cut) {
					obs.BeforeGap = nil
					obs.FirstRetainedGap = nil
					observationsExpired = true
				} else if obs.BeforeGap != nil && obs.BeforeGap.At.Before(cut) {
					obs.BeforeGap = nil
					observationsExpired = true
				}
			}
			if len(kept) != len(old.Domains) || observationsExpired {
				old.Domains = kept
				data, err := encodeState(old)
				if err != nil {
					return gate("encode_payload", err)
				}
				if len(data) > trendStateMaxBytes {
					return capacity("encoded_state_bytes", "trend payload cap", int64(len(data)), trendStateMaxBytes)
				}
				retained += int64(len(data) - len(b.Get([]byte("current"))))
				if err = b.Put([]byte("current"), data); err != nil {
					return err
				}
			}
			// Legacy contexts have no subtotal until their first budget operation.
			if raw := b.Get(contextBytesKey); raw != nil && retained != before {
				n := number(raw) + retained - before
				if n < 0 {
					return gate("retained_accounting", errors.New("invalid trend accounting"))
				}
				return b.Put(contextBytesKey, stamp(n))
			}
			return nil
		})
		if returnErr != nil {
			return returnErr
		}
		if retained < 0 {
			return gate("retained_accounting", errors.New("invalid trend accounting"))
		}
		return root.Put([]byte("bytes"), stamp(retained))
	})
}
func (s *Store) AppendTrends(batch TrendBatch) error {
	s.transitionMu.Lock()
	defer s.transitionMu.Unlock()
	if e := batch.Validate(); e != nil {
		return e
	}
	if e := s.expireTrends(batch.At); e != nil {
		return e
	}
	return s.db.Update(func(tx *bolt.Tx) error {
		root := tx.Bucket(trendBucket)
		if root == nil || string(root.Get([]byte("schema"))) != "1" {
			return gate("store_schema", errors.New("trends unavailable"))
		}
		freeBytes := int64(s.db.Stats().FreePageN) * int64(s.db.Info().PageSize)
		if e := historyDiskGuard(tx.Size(), freeBytes, s.trendBudget()); e != nil {
			return e
		}
		key := signalContextKey(batch.Context)
		if root.Bucket(key) == nil {
			n := 0
			_ = root.ForEach(func(_, v []byte) error {
				if v == nil {
					n++
				}
				return nil
			})
			if n >= MaxScopes {
				return capacity("context_count", "trend context cap", int64(n+1), MaxScopes)
			}
		}
		b, e := root.CreateBucketIfNotExists(key)
		if e != nil {
			return e
		}
		var old TrendBatch
		if e = decodeState(b.Get([]byte("current")), &old); e != nil {
			return e
		}
		if batch.At.Before(old.At) {
			return nil
		}
		trace := cloneTransitionDiagnostics(s.transitions[batch.Context], batch.Context, batch.Epoch)
		trace.hour = newTransitionHour(batch.At, batch.Epoch)
		trace.hour.Coalesced, trace.hour.Overflow = batch.Diagnostics.Coalesced, batch.Diagnostics.Overflow
		trace.AcceptedAt = batch.At
		trace.Coalesced = batch.Diagnostics.Coalesced
		trace.Overflow = batch.Diagnostics.Overflow
		batch.transitionTrace = trace
		batch.comparisonCutoff = batch.At.Add(-time.Duration(s.retention) * 24 * time.Hour)
		next, hour := reduceTrends(old, batch)
		tx.OnCommit(func() {
			trace.hour = nil
			if s.transitions == nil {
				s.transitions = make(map[string]*TransitionDiagnostics)
			}
			s.transitions[batch.Context] = trace
		})
		if batch.FullProjection && next.Diagnostics.CapLosses > batch.Diagnostics.CapLosses {
			if next.admissionFailure == nil {
				return gate("canonical_admission", errors.New(canonicalCap))
			}
			return next.admissionFailure
		}

		next.Diagnostics.LastSample = time.Time{}
		next.Diagnostics.SourceAt = time.Time{}
		for _, d := range next.Domains {
			if d.BaselineKnown && d.ObservedAt.After(next.Diagnostics.LastSample) {
				next.Diagnostics.LastSample = d.ObservedAt
			}
			if d.BaselineKnown && (next.Diagnostics.SourceAt.IsZero() || d.SourceAt.Before(next.Diagnostics.SourceAt)) {
				next.Diagnostics.SourceAt = d.SourceAt
			}
		}
		h, e := b.CreateBucketIfNotExists([]byte("hours"))
		if e != nil {
			return e
		}
		hk := stamp(hour.At.Unix())
		var prior TrendHour
		if e = decodeTrend(h.Get(hk), &prior, trendHourMaxBytes); e != nil {
			return e
		}
		// Hourly compaction must obey the same identity boundary as the reducer.
		// Otherwise a reset with no baseline inherits old-epoch transitions with
		// a zero sample timestamp (and may even retain old node identities).
		if old.Epoch != next.Epoch {
			prior = TrendHour{}
		}
		// Last observed active subtotal, summed confirmed transitions; retain coverage
		// warnings across the hour without erasing usable contributions.
		groups := map[string]*TrendGroup{}
		for i := range hour.Groups {
			g := &hour.Groups[i]
			groups[trendKey(g.Kind, g.Key)] = g
		}
		extra := []TrendGroup{}
		for _, p := range prior.Groups {
			g := groups[trendKey(p.Kind, p.Key)]
			if g == nil {
				if p.Counts != nil {
					p.ConfirmedChanges = p.Counts.Changes
				}
				p.Counts = nil
				p.Reason = "coverage-changed-within-hour"
				p.Coverage = "unknown"
				p.ChangesCoverage = "unknown"
				extra = append(extra, p)
				continue
			}
			if p.Counts != nil {
				p.ConfirmedChanges = p.Counts.Changes
			}
			g.FirstSeen += p.FirstSeen
			g.ConfirmedChanges += p.ConfirmedChanges
			if g.ConfirmedChanges > 0 && g.ChangesCoverage == "unknown" {
				g.ChangesCoverage = "partial"
			}
			if p.ChangesCoverage != "complete" || old.Policy != next.Policy || old.Epoch != next.Epoch {
				if g.ChangesCoverage == "complete" {
					g.ChangesCoverage = "partial"
				}
			}
			if p.Counts == nil || g.Counts == nil {
				if g.Reason == "" {
					g.Reason = "gap-within-hour"
				}
			}
			if g.Counts != nil {
				g.Counts.FirstSeen = g.FirstSeen
				g.Counts.Changes = g.ConfirmedChanges
			}
			if old.Policy != next.Policy || old.Epoch != next.Epoch {
				g.Reason = "policy-changed-within-hour"
			}
			if p.Coverage != "complete" && g.Reason == "" {
				g.Reason = "partial-within-hour"
			}
			if g.Counts == nil {
				g.Coverage = "unknown"
			} else if g.Reason != "" {
				g.Coverage = "partial"
			}
		}
		hour.Groups = append(hour.Groups, extra...)
		if !prior.At.IsZero() && prior.TransitionEvidence == nil {
			trace.hour.Incomplete = true
		}
		evidence := mergeTransitionHours(prior.TransitionEvidence, trace.hour)
		admitTrendGroups(&next, &hour, prior)
		if batch.FullProjection && next.Diagnostics.CapLosses > batch.Diagnostics.CapLosses {
			if next.admissionFailure == nil {
				return gate("canonical_admission", errors.New(canonicalCap))
			}
			return next.admissionFailure
		}

		observations := next.PodObservations
		next.PodObservations = nil // admit canonical state and existing hourly evidence first
		current, e := encodeState(next)
		if e != nil {
			return gate("encode_payload", e)
		}
		payload, e := json.Marshal(hour)
		if e != nil {
			return gate("encode_payload", e)
		}
		if len(current) > trendStateMaxBytes {
			return capacity("encoded_state_bytes", "trend payload cap", int64(len(current)), trendStateMaxBytes)
		}
		if len(payload) > trendHourMaxBytes {
			return capacity("encoded_hour_bytes", "trend payload cap", int64(len(payload)), trendHourMaxBytes)
		}
		previous, e := contextRetainedBytes(b)
		if e != nil {
			return e
		}
		limit := s.trendBudget()
		retained := previous + int64(len(current)-len(b.Get([]byte("current")))+len(payload)-len(h.Get(hk)))
		retained, e = rotatePriorHours(h, hk, retained, limit)
		if e != nil {
			return e
		}
		if batch.FullProjection && retained > limit {
			// The retained-byte budget may have less headroom than
			// the per-context state budget. Drop comparators, never active rows.
			for i := range next.Domains {
				d := &next.Domains[i]
				if d.LastComplete != nil {
					d.ComparisonLostAt, d.LastComplete = d.LastComplete.At, nil
				}
			}
			before := len(current)
			current, e = encodeState(next)
			if e != nil {
				return gate("encode_payload", e)
			}
			retained += int64(len(current) - before)
		}
		// Optional evidence uses only headroom left by the canonical append.
		// Include its JSON field envelope in both exact budgets.
		budget := min(int64(trendHourMaxBytes-len(payload)), limit-retained) - int64(len(`,"transitionEvidence":`))
		hour.TransitionEvidence = fitTransitionHour(evidence, int(budget))
		if hour.TransitionEvidence != nil {
			withEvidence, err := json.Marshal(hour)
			if err != nil {
				return gate("encode_payload", err)
			}
			retained += int64(len(withEvidence) - len(payload))
			payload = withEvidence
		}
		if len(observations) > 0 {
			next.PodObservations = observations
			withObservations, err := encodeState(next)
			if err != nil {
				return gate("encode_payload", err)
			}
			extra := int64(len(withObservations) - len(current))
			if len(withObservations) <= trendStateMaxBytes && retained+extra <= limit {
				current = withObservations
				retained += extra
			}
		}
		if retained < 0 {
			return gate("retained_accounting", errors.New("trend retained byte cap"))
		}
		if retained > limit {
			return capacity("retained_bytes", "trend retained byte cap", retained, limit)
		}
		if e = b.Put([]byte("current"), current); e != nil {
			return e
		}
		if e = h.Put(hk, payload); e != nil {
			return e
		}
		return putContextBytes(root, b, previous, retained)
	})
}
func (s *Store) QueryTrends(q TrendQuery) (TrendResponse, error) {
	return s.QueryTrendsContext(context.Background(), q)
}
