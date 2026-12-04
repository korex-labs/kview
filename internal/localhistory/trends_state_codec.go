package localhistory

import (
	"bytes"
	"encoding/json"
	"errors"
	"time"
)

// Private on-disk domain schema. The conversions to/from TrendDomain deliberately
// stop compiling if a field is added without a storage decision.
type diskDomain struct {
	ComparisonLostAt   time.Time         `json:"x,omitzero"`
	LastComplete       *SparseComparison `json:"l,omitempty"`
	RestoredComplete   bool              `json:"rc,omitempty"`
	PolicyFingerprint  string            `json:"-"`
	SourceStatus       string            `json:"ss,omitempty"`
	EvidenceAt         time.Time         `json:"e,omitzero"`
	CachedPopulation   bool              `json:"cp,omitempty"`
	BaselineKnown      bool              `json:"bk,omitempty"`
	BaselinePolicy     string            `json:"p,omitempty"`
	ObservedAt         time.Time         `json:"o,omitzero"`
	Gap                bool              `json:"gap,omitempty"`
	CarriedForward     bool              `json:"cf,omitempty"`
	Namespace          string            `json:"n,omitempty"`
	Rule               string            `json:"r"`
	SourceAt           time.Time         `json:"a,omitzero"`
	Generation         string            `json:"g,omitempty"`
	Complete           bool              `json:"c,omitempty"`
	TransitionsUnknown bool              `json:"u,omitempty"`
	Reason             string            `json:"why,omitempty"`
	Signals            []TrendSignal     `json:"s,omitzero"`
}

type storedDomain struct {
	diskDomain
	// References distinguish equal values from absent timestamps/policies.
	CommonPolicy bool `json:"P0,omitempty"`
	BatchClock   bool `json:"T0,omitempty"`
}

func packDomain(d TrendDomain, b *TrendBatch) storedDomain {
	w := storedDomain{diskDomain: diskDomain(d)}
	if d.BaselinePolicy != "" && d.BaselinePolicy == b.Policy {
		w.CommonPolicy = true
		w.BaselinePolicy = ""
	}
	if !d.ObservedAt.IsZero() && d.ObservedAt.Equal(b.At) && d.ObservedAt.Location() == b.At.Location() {
		w.BatchClock = true
		w.ObservedAt = time.Time{}
	}
	return w
}
func (w storedDomain) domain(b *TrendBatch) TrendDomain {
	d := TrendDomain(w.diskDomain)
	if w.CommonPolicy {
		d.BaselinePolicy = b.Policy
	}
	if w.BatchClock {
		d.ObservedAt = b.At
	}
	return d
}

// Incremental (non-Dashboard) batches retain their existing admission and format.
func admissionDomain(d TrendDomain, b *TrendBatch) []byte {
	var value any = d
	if b.FullProjection {
		value = packDomain(d, b)
	}
	raw, _ := json.Marshal(value) // final state encoding returns serialization errors
	return raw
}

type domainEnvelope[T any] struct {
	Version int `json:"v"`
	Rows    T   `json:"rows"`
}

func encodeState(b TrendBatch) ([]byte, error) {
	if !b.FullProjection {
		return json.Marshal(b)
	}
	var ds []storedDomain
	if b.Domains != nil {
		ds = make([]storedDomain, len(b.Domains))
	}
	for i, d := range b.Domains {
		ds[i] = packDomain(d, &b)
	}
	return json.Marshal(struct {
		*TrendBatch
		Domains domainEnvelope[[]storedDomain] `json:"domains"`
	}{&b, domainEnvelope[[]storedDomain]{Version: 2, Rows: ds}})
}

// Read even legacy signal arrays with a cardinality bound before allocating
// their entire decoded representation. Small arrays cannot contain more than
// the cap: each element needs at least one token byte and a separator.
type stateSignals []TrendSignal

func (s *stateSignals) UnmarshalJSON(raw []byte) error {
	if len(raw) < 2*TrendMaxSignals {
		return json.Unmarshal(raw, (*[]TrendSignal)(s))
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	tok, err := dec.Token()
	if err != nil || tok != json.Delim('[') {
		return errors.New("invalid trend signals")
	}
	*s = stateSignals{}
	for dec.More() {
		if len(*s) >= TrendMaxSignals {
			return errors.New("trend signal limit")
		}
		var signal TrendSignal
		if err := dec.Decode(&signal); err != nil {
			return err
		}
		*s = append(*s, signal)
	}
	return nil
}

type readComparison struct {
	SparseComparison
	Rows stateSignals `json:"signals"`
}

func (c *readComparison) comparison() *SparseComparison {
	if c == nil {
		return nil
	}
	c.Signals = c.Rows
	return &c.SparseComparison
}

// Enforce the stored byte ceiling before parsing. Stream domains so even a
// small malformed document containing many empty entries cannot preallocate an
// unbounded domain slice. Unversioned state is read in its original shape.
func decodeState(raw []byte, b *TrendBatch) error {
	var next TrendBatch
	wire := struct {
		*TrendBatch
		Domains json.RawMessage `json:"domains"`
	}{TrendBatch: &next}
	if err := decodeTrend(raw, &wire, trendStateMaxBytes); err != nil {
		return err
	}
	// The object (rather than the old array) makes older writers fail closed.
	compact := len(wire.Domains) > 0 && wire.Domains[0] == '{'
	if compact {
		var wrapper domainEnvelope[json.RawMessage]
		if err := json.Unmarshal(wire.Domains, &wrapper); err != nil {
			return gate("decode_payload", err)
		}
		if wrapper.Version != 2 || len(wrapper.Rows) == 0 || (wrapper.Rows[0] != '[' && !bytes.Equal(wrapper.Rows, []byte("null"))) {
			return gate("decode_payload", errors.New("invalid compact trend state"))
		}
		wire.Domains = wrapper.Rows
	}
	if len(wire.Domains) > 0 && !bytes.Equal(wire.Domains, []byte("null")) {
		dec := json.NewDecoder(bytes.NewReader(wire.Domains))
		tok, err := dec.Token()
		if err != nil || tok != json.Delim('[') {
			return gate("decode_payload", errors.New("invalid trend domains"))
		}
		n := 0
		next.Domains = []TrendDomain{}
		for dec.More() {
			if len(next.Domains) >= TrendMaxDomains {
				return capacity("reducer_domains", canonicalCap, int64(len(next.Domains)+1), TrendMaxDomains)
			}
			var d TrendDomain
			if compact {
				var w struct {
					storedDomain
					Rows       stateSignals    `json:"s"`
					Comparison *readComparison `json:"l"`
				}
				err = dec.Decode(&w)
				d = w.domain(&next)
				d.Signals = w.Rows
				d.LastComplete = w.Comparison.comparison()
			} else {
				var w struct {
					*TrendDomain
					Rows       stateSignals    `json:"signals"`
					Comparison *readComparison `json:"lastComplete"`
				}
				w.TrendDomain = &d
				err = dec.Decode(&w)
				d.Signals = w.Rows
				d.LastComplete = w.Comparison.comparison()
			}
			if err != nil {
				return gate("decode_payload", err)
			}
			n += d.retainedSignals()
			if n > TrendMaxSignals {
				return capacity("reducer_signals", canonicalCap, int64(n), TrendMaxSignals)
			}
			next.Domains = append(next.Domains, d)
		}
	}
	*b = next
	return nil
}
