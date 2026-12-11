package localhistory

import (
	"encoding/json"
	"time"

	bolt "go.etcd.io/bbolt"
)

const trendQuarter = 15 * time.Minute

var quartersKey = []byte("quarters")

// Keep the current UTC slot plus the preceding 95, even during an incomplete slot.
func quarterStart(now time.Time) time.Time {
	return now.UTC().Truncate(trendQuarter).Add(-95 * trendQuarter)
}

// PublicationAt bounds the whole compacted slot, including carried source observations.
type trendQuarterSlot struct {
	TrendHour
	PublicationAt time.Time `json:"publicationAt"`
}

// Fork the publication aggregate before hourly compaction mutates its counters.
func quarterSnapshot(hour TrendHour, at time.Time) trendQuarterSlot {
	q := hour
	q.At = at.UTC().Truncate(trendQuarter)
	q.Groups = make([]TrendGroup, len(hour.Groups))
	for i, g := range hour.Groups {
		g.At = q.At
		if g.Counts != nil {
			c := *g.Counts
			g.Counts = &c
		}
		q.Groups[i] = g
	}
	return trendQuarterSlot{TrendHour: q, PublicationAt: at.UTC()}
}

// The bucket sequence stores its exact payload subtotal, updated with each mutation.
func quarterBytes(b *bolt.Bucket) int64 {
	if q := b.Bucket(quartersKey); q != nil {
		return int64(q.Sequence())
	}
	return 0
}

func trimQuarters(b *bolt.Bucket, oldest time.Time, budget int64) (int64, error) {
	q := b.Bucket(quartersKey)
	if q == nil {
		return 0, nil
	}
	total := int64(q.Sequence())
	c := q.Cursor()
	for k, v := c.First(); k != nil && (number(k) < oldest.Unix() || total > budget); k, v = c.First() {
		total -= int64(len(v))
		if err := c.Delete(); err != nil {
			return 0, err
		}
	}
	if total != int64(q.Sequence()) {
		if err := q.SetSequence(uint64(total)); err != nil {
			return 0, err
		}
	}
	return total, nil
}

func storeQuarter(b *bolt.Bucket, slot trendQuarterSlot, old TrendBatch, budget int64) (int64, error) {
	q, err := b.CreateBucketIfNotExists(quartersKey)
	if err != nil {
		return 0, err
	}
	k := stamp(slot.At.Unix())
	raw := q.Get(k)
	var prior TrendHour
	// Bad optional data must not prevent a canonical publication from committing.
	priorOK := decodeTrend(raw, &prior, trendHourMaxBytes) == nil && prior.Epoch == slot.Epoch && old.Epoch == slot.Epoch
	if priorOK {
		mergeTrendSlot(&slot.TrendHour, prior, old.Policy != slot.Policy)
	} else if old.Epoch == slot.Epoch && old.At.UTC().Truncate(trendQuarter).Equal(slot.At) {
		// A legacy or budget-omitted prefix cannot establish complete slot changes.
		for i := range slot.Groups {
			slot.Groups[i].SeverityDelta = nil
			slot.Groups[i].DirectionalDelta = nil
			if slot.Groups[i].ChangesCoverage == "complete" {
				slot.Groups[i].ChangesCoverage = "partial"
			}
		}
	}
	var payload []byte
	if len(slot.Groups) <= TrendMaxGroups {
		payload, err = json.Marshal(slot)
		if err != nil {
			return 0, err
		}
		if len(payload) > trendHourMaxBytes || int64(len(payload)) > budget {
			payload = nil
		}
	}
	// Remove an obsolete same-slot value even if its replacement cannot fit.
	if raw != nil {
		size := len(raw)
		if err = q.Delete(k); err != nil {
			return 0, err
		}
		if err = q.SetSequence(q.Sequence() - uint64(size)); err != nil {
			return 0, err
		}
	}
	total, err := trimQuarters(b, time.Time{}, budget-int64(len(payload)))
	if err != nil || payload == nil {
		return total, err
	}
	if err = q.Put(k, payload); err != nil {
		return 0, err
	}
	total += int64(len(payload))
	return total, q.SetSequence(uint64(total))
}

func mergeTrendSlot(hour *TrendHour, prior TrendHour, policyChanged bool) {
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
		// A legacy prefix has no severity evidence. Never present a known
		// suffix as the breakdown of the entire slot. Allocate a new value:
		// hourly and quarter snapshots initially share the publication delta.
		if g.SeverityDelta != nil && p.SeverityDelta != nil {
			a, b := g.SeverityDelta, p.SeverityDelta
			sum := a.plus(*b)
			g.SeverityDelta = &sum
		} else {
			g.SeverityDelta = nil
		}
		g.DirectionalDelta = mergeDirectionalDelta(g.DirectionalDelta, p.DirectionalDelta)
		g.FirstSeen += p.FirstSeen
		g.ConfirmedChanges += p.ConfirmedChanges
		if g.ConfirmedChanges > 0 && g.ChangesCoverage == "unknown" {
			g.ChangesCoverage = "partial"
		}
		if p.ChangesCoverage != "complete" || policyChanged {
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
		if policyChanged {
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
}
