package localhistory

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"sort"
	"time"

	bolt "go.etcd.io/bbolt"
)

// QueryTrendsContext cooperatively stops scans and projections when the caller leaves.
func (s *Store) QueryTrendsContext(ctx context.Context, q TrendQuery) (TrendResponse, error) {
	q.Normalize()
	asOf := q.AsOf
	if asOf.IsZero() {
		asOf = time.Now().UTC()
	}
	fineCutoff := quarterStart(asOf.Add(-time.Nanosecond))
	if asOf.After(q.To) {
		asOf = q.To
	}
	out := TrendResponse{AsOf: asOf, SchemaVersion: 1, Context: q.Context, From: q.From, To: q.To, Severity: []TrendSeries{}, Rules: []TrendSeries{}, Nodes: []TrendSeries{}, Namespaces: []TrendSeries{}, Diagnostics: TrendDiagnostics{SupportedRules: []string{}, UnsupportedRules: []string{}, Reasons: map[string]int{}}}
	if e := q.Validate(); e != nil {
		return out, e
	}
	if err := ctx.Err(); err != nil {
		return out, err
	}
	budget := queryBudget{used: 4096}
	err := s.db.View(func(tx *bolt.Tx) error {
		run := func(h *bolt.Bucket, epoch string) error {
			return runTrendWindow(ctx, h, epoch, q, time.Duration(s.retention)*24*time.Hour, &out, &budget, fineCutoff)
		}
		out.Diagnostics.DatabaseBytes = tx.Size()
		root := tx.Bucket(trendBucket)
		if root == nil {
			return run(nil, "")
		}
		if string(root.Get([]byte("schema"))) != "1" {
			return errors.New("unsupported trend schema")
		}

		b := root.Bucket(signalContextKey(q.Context))
		if b == nil {
			return run(nil, "")
		}
		// Queries need diagnostics, not the potentially large transition evidence.
		var current struct {
			Epoch       string          `json:"epoch"`
			Diagnostics json.RawMessage `json:"diagnostics"`
		}
		if e := decodeTrend(b.Get([]byte("current")), &current, trendStateMaxBytes); e != nil {
			return e
		}
		if err := budget.add(8*len(current.Diagnostics) + len(current.Epoch)); err != nil {
			return err
		}
		if len(current.Diagnostics) != 0 {
			var diagnostics TrendDiagnostics
			if err := json.Unmarshal(current.Diagnostics, &diagnostics); err != nil {
				return err
			}
			out.Diagnostics = diagnostics
		} else {
			out.Diagnostics = TrendDiagnostics{}
		}
		retained, err := contextRetainedBytes(b)
		if err != nil {
			return err
		}
		out.Diagnostics.RetainedBytes = retained
		out.Diagnostics.DatabaseBytes = tx.Size()
		if !out.Diagnostics.SourceAt.IsZero() {
			age := int64(asOf.Sub(out.Diagnostics.SourceAt) / time.Second)
			if age < 0 {
				age = 0
			}
			out.Diagnostics.SourceAgeSeconds = &age
		}
		h := b.Bucket([]byte("hours"))
		if h == nil {
			return run(nil, current.Epoch)
		}
		out.Diagnostics.RetainedHours = h.Stats().KeyN
		if q.ResolutionMinutes == 15 {
			h = b.Bucket(quartersKey)
		}
		return run(h, current.Epoch)
	})
	return out, err
}

// The estimate includes reserved slices, identity maps, retained strings, and the
// active decoder, not the sum of documents read. It is not a process RSS limit.
type queryBudget struct{ used, decoding int }

func (b *queryBudget) add(n int) error {
	if n > trendQueryMemoryBudget-b.used-b.decoding {
		return ErrTrendQueryLimit
	}
	b.used += n
	return nil
}

type queryID struct{ kind, key string }
type querySeries struct {
	seen bool
	last TrendPoint
	// Reference only into the current hour. Cleared before decoding the next.
	current                    *TrendPoint
	total, changes             int
	observed, nonzeroOrPartial bool
	output                     *TrendSeries
}

func pointStrings(p TrendPoint) int {
	return len(p.Reason) + len(p.Coverage) + len(p.ChangesCoverage) + len(p.Freshness)
}

type trendPass struct {
	fineCutoff time.Time
	ctx        context.Context
	q          TrendQuery
	out        *TrendResponse
	budget     *queryBudget
	retention  time.Duration
	rows       map[queryID]*querySeries
	emit       bool
	ranked     map[string]bool
	options    map[string]*[]TrendOption
}

func runTrendWindow(ctx context.Context, h *bolt.Bucket, epoch string, q TrendQuery, retention time.Duration, out *TrendResponse, budget *queryBudget, fineCutoff time.Time) error {
	out.Catalog = NewTrendCatalog()
	isRanked := func(mode string) bool { return mode == "topChanges10" || mode == "topSignals10" }
	p := trendPass{
		fineCutoff: fineCutoff, ctx: ctx, q: q, out: out, budget: budget, retention: retention,
		rows:    make(map[queryID]*querySeries),
		ranked:  map[string]bool{"rules": isRanked(q.RulesMode), "nodes": isRanked(q.NodesMode), "namespaces": isRanked(q.NamespacesMode)},
		options: map[string]*[]TrendOption{"rules": &out.Catalog.Rules, "nodes": &out.Catalog.Nodes, "namespaces": &out.Catalog.Namespaces},
	}
	if err := p.scan(h, epoch); err != nil {
		return err
	}
	selected := map[queryID]*querySeries{}
	for _, chart := range []struct {
		kind, mode string
		chosen     []string
		dest       *[]TrendSeries
	}{
		{"severity", "custom", []string{"all"}, &out.Severity},
		{"rules", q.RulesMode, q.Rules, &out.Rules},
		{"nodes", q.NodesMode, q.Nodes, &out.Nodes},
		{"namespaces", q.NamespacesMode, q.Namespaces, &out.Namespaces},
	} {
		keys := chart.chosen
		for id, row := range p.rows {
			if err := ctx.Err(); err != nil {
				return err
			}
			if id.kind != chart.kind {
				continue
			}

			switch chart.mode {
			case "topChanges10":
				if row.changes <= 0 {
					continue
				}
			case "topSignals10":
				if row.observed && !row.nonzeroOrPartial {
					continue
				}
			default:
				continue
			}
			keys = append(keys, id.key)
		}
		if chart.mode == "topChanges10" || chart.mode == "topSignals10" {
			score := func(k string) int {
				row := p.rows[queryID{chart.kind, k}]
				if chart.mode == "topChanges10" {
					return row.changes
				}
				return row.total
			}
			sort.Slice(keys, func(i, j int) bool {
				a, b := score(keys[i]), score(keys[j])
				if a != b {
					return a > b
				}
				return keys[i] < keys[j]
			})
			keys = keys[:min(len(keys), 10)]
		}
		hours := int(q.To.Sub(q.From) / q.step())
		*chart.dest = make([]TrendSeries, len(keys))
		for i, k := range keys {
			id := queryID{chart.kind, k}

			// Exact capacity, plus pointed-to counts/age, allocator slack and selection state.
			bytesPerPoint := 408 // includes the optional retained directional counters
			if chart.kind == "severity" {
				bytesPerPoint += 32
			}
			if err := budget.add(bytesPerPoint*hours + 768 + 2*len(k)); err != nil {
				return err
			}
			s := &(*chart.dest)[i]
			*s = TrendSeries{Key: k, Label: k, Points: make([]TrendPoint, 0, hours)}
			selected[id] = &querySeries{output: s}
		}
	}
	p.rows, p.emit = selected, true
	out.Diagnostics.CoverageGaps = 0
	return p.scan(h, epoch)
}

// Walk the predecessor and aligned output window in order. Missing and wrong-epoch
// hours have no observations but still participate in projection and ranking.
func (p *trendPass) scan(h *bolt.Bucket, epoch string) error {
	var c *bolt.Cursor
	var k, v []byte
	start := stamp(p.q.From.Unix())
	if h != nil {
		c = h.Cursor()
		k, v = c.Seek(start)
		if p.q.ResolutionMinutes == 15 {
			if p.fineCutoff.After(p.q.From) {
				k, v = c.Seek(stamp(p.fineCutoff.Unix()))
			}
		} else if k == nil {
			k, v = c.Last()
		} else if k, v = c.Prev(); k == nil {
			k, v = c.First()
		}
	}
	for at := p.q.From; at.Before(p.q.To); at = at.Add(p.q.step()) {
		if err := p.ctx.Err(); err != nil {
			return err
		}
		for k != nil && bytes.Compare(k, stamp(at.Unix())) <= 0 {
			if err := p.readHour(v, epoch); err != nil {
				return err
			}
			k, v = c.Next()
		}
		for id, row := range p.rows {
			if err := p.ctx.Err(); err != nil {
				return err
			}
			point := TrendPoint{}
			present := row.current != nil
			if present {
				point = *row.current
			}
			projected := projectTrendPoint(at, p.out.AsOf, row.last, point, present, p.retention, p.q.step())
			if present {
				if p.q.ResolutionMinutes != 15 {
					if err := p.budget.add(pointStrings(point) - pointStrings(row.last)); err != nil {
						return err
					}
					row.last = point
				}
				row.current = nil
			}
			if projected.Counts != nil {
				n := projected.Counts.High + projected.Counts.Medium + projected.Counts.Low
				row.total += n
				row.observed = true
				row.nonzeroOrPartial = row.nonzeroOrPartial || n != 0 || projected.Coverage != "complete"
			}
			row.changes += projected.ConfirmedChanges + projected.FirstSeen
			if s := row.output; s != nil {
				if err := p.budget.add(pointStrings(projected)); err != nil {
					return err
				}
				s.Points = append(s.Points, projected)
				s.TotalScore = row.total
				s.ChangesScore = row.changes
				if id.kind == "severity" && (projected.Counts == nil || projected.Coverage != "complete") {
					p.out.Diagnostics.CoverageGaps++
				}
			}
		}
		p.budget.decoding = 0
	}
	return p.ctx.Err()
}

// Charge only live catalog identities, including backing-array growth. At capacity
// AddTrendOption may replace the largest key, not grow the catalog.
func (p *trendPass) catalogOption(dest *[]TrendOption, option TrendOption) error {
	rows := *dest
	n := len(rows)
	var evicted TrendOption
	if n == TrendCatalogLimit {
		evicted = rows[n-1]
	}
	overflow := AddTrendOption(dest, option)
	p.out.Catalog.Truncated = p.out.Catalog.Truncated || overflow
	if len(*dest) > n {
		return p.budget.add(128 + len(option.Key) + len(option.Label))
	}
	if overflow && option.Key < evicted.Key {
		return p.budget.add(len(option.Key) + len(option.Label) - len(evicted.Key) - len(evicted.Label))
	}
	return nil
}

type queryHour struct {
	PublicationAt time.Time
	Epoch         string
	At            time.Time
	Groups        []TrendGroup
}

func (p *trendPass) readHour(raw []byte, epoch string) error {
	if len(raw) > trendHourMaxBytes {
		return errors.New("trend payload cap")
	}
	p.budget.decoding = 8 * len(raw)
	if err := p.budget.add(0); err != nil {
		return err
	}
	// Do not decode optional evidence during ordinary queries or winner replay.
	var hour queryHour
	var evidence json.RawMessage
	if !p.emit && p.q.TransitionDetails {
		record := struct {
			*queryHour
			TransitionEvidence json.RawMessage
		}{queryHour: &hour}
		if err := json.Unmarshal(raw, &record); err != nil {
			return err
		}
		evidence = record.TransitionEvidence
	} else if err := json.Unmarshal(raw, &hour); err != nil {
		return err
	}
	if hour.Epoch != epoch || hour.PublicationAt.After(p.out.AsOf) {
		return nil
	}
	pred := hour.At.Before(p.q.From)
	if !pred && len(evidence) > 0 && !bytes.Equal(evidence, []byte("null")) {
		if err := p.budget.add(256 + 8*len(evidence)); err != nil {
			return err
		}
		var e TransitionHourEvidence
		if err := json.Unmarshal(evidence, &e); err != nil {
			return err
		}
		if e.visibleAt(hour.At, epoch, p.out.AsOf) {
			e.PublicationAt = time.Time{} // Store-only bound, not part of the public evidence DTO.
			filterTransitionHour(&e, p.q)
			p.out.TransitionHours = append(p.out.TransitionHours, e)
		}
	}
	for _, g := range hour.Groups {
		n := g.ConfirmedChanges
		if g.Counts != nil {
			n = g.Counts.Changes
		}
		if n > 0 && (g.SampleAt.IsZero() || g.SampleAt.Before(hour.At)) {
			hour.Groups = []TrendGroup{{Kind: "severity", Key: "all", Label: "all", TrendPoint: TrendPoint{At: hour.At, Reason: "invalid-retained-hour", Coverage: "unknown", ChangesCoverage: "unknown", Freshness: "unknown"}}}
			if !p.emit {
				if p.out.Diagnostics.Reasons == nil {
					p.out.Diagnostics.Reasons = map[string]int{}
				}
				p.out.Diagnostics.Reasons["invalid-retained-hour"]++
			}
			break
		}
	}
	if !pred && len(hour.Groups) == 1 && hour.Groups[0].Reason == "invalid-retained-hour" {
		for _, row := range p.rows {
			p.budget.used -= pointStrings(row.last)
			row.last = TrendPoint{}
		}
	}
	for i := range hour.Groups {
		if err := p.ctx.Err(); err != nil {
			return err
		}
		g := &hour.Groups[i]
		if g.SampleAt.After(p.out.AsOf) || hour.At.After(p.out.AsOf) {
			continue
		}
		id := queryID{g.Kind, g.Key}
		row := p.rows[id]
		if !p.emit && row == nil {
			if dest := p.options[g.Kind]; dest != nil {
				if err := p.catalogOption(dest, TrendOption{Key: g.Key, Label: g.Label}); err != nil {
					return err
				}
			}
			if !p.ranked[g.Kind] {
				continue
			}
		}
		if row == nil {
			if p.emit {
				continue
			}
			if err := p.budget.add(768 + 3*len(g.Key) + 3*len(g.Kind) + 2*len(g.Label)); err != nil {
				return err
			}
			row = &querySeries{}
			p.rows[id] = row
		}
		if p.emit && !row.seen {
			if err := p.budget.add(len(g.Label)); err != nil {
				return err
			}
			row.output.Label = g.Label
			row.seen = true
		}
		if g.Counts != nil {
			g.ConfirmedChanges = g.Counts.Changes
		}
		if pred {
			if err := p.budget.add(pointStrings(g.TrendPoint) - pointStrings(row.last)); err != nil {
				return err
			}
			row.last = g.TrendPoint
		} else {
			row.current = &g.TrendPoint
		}
	}
	return nil
}
