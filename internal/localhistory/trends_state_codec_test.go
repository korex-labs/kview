package localhistory

import (
	"encoding/json"
	"fmt"
	"reflect"
	"strings"
	"testing"
	"time"

	bolt "go.etcd.io/bbolt"
)

func TestCompactStateKeepsDomainEvidence(t *testing.T) {
	b := trendFixture(epoch)
	b.FullProjection = true
	s := TrendSignal{ID: "id", IdentityKey: "key", ResourceUID: "uid", Node: TrendNodeKey("node", "uid"), Severity: "high", IdentityKnown: true}
	b.Domains = []TrendDomain{
		{Namespace: "ns", Rule: "known-empty", SourceAt: epoch, ObservedAt: epoch, EvidenceAt: epoch, BaselinePolicy: b.Policy, Generation: "complete", Complete: true, BaselineKnown: true, SourceStatus: "available", CachedPopulation: true, Signals: []TrendSignal{}},
		{Namespace: "ns", Rule: "unknown", ObservedAt: epoch.Add(-time.Hour), BaselinePolicy: "different", Generation: "partial", ComparisonLostAt: epoch, Gap: true, TransitionsUnknown: true, RestoredComplete: true, Reason: "partial", CarriedForward: true},
		{Rule: "sparse", LastComplete: &SparseComparison{At: epoch, Policy: "prior", Generation: "g", Signals: []TrendSignal{s}}, Signals: []TrendSignal{{ID: "multi", Severity: "medium", Multiplicity: 4}}},
		{Rule: "same", LastComplete: &SparseComparison{At: epoch, UsesCurrent: true}, Signals: []TrendSignal{s}},
	}
	for _, marshal := range []func(TrendBatch) ([]byte, error){func(b TrendBatch) ([]byte, error) { return json.Marshal(b) }, encodeState} {
		raw, err := marshal(b)
		if err != nil {
			t.Fatal(err)
		}
		var got TrendBatch
		if err := decodeState(raw, &got); err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(b, got) {
			t.Fatalf("state mismatch: %+v", got)
		}
	}
}
func TestCompactStateDecodeBounds(t *testing.T) {
	for _, raw := range []string{strings.Repeat(" ", trendStateMaxBytes+1), `{"domains":{"v":99,"rows":[]}}`, `{"domains":[` + strings.Repeat(`{},`, TrendMaxDomains) + `{}]}`, `{"domains":[{"signals":[` + strings.Repeat(`{},`, TrendMaxSignals) + `{}]}]}`, `{"domains":{"v":2,"rows":[{"l":{"signals":[` + strings.Repeat(`{},`, TrendMaxSignals) + `{}]}}]}}`} {
		b := TrendBatch{Context: "unchanged"}
		if decodeState([]byte(raw), &b) == nil || b.Context != "unchanged" {
			t.Fatal("malformed or oversized state accepted")
		}
	}
}
func TestCompactStateCanonicalWideAdmission(t *testing.T) {
	store, path := trendStore(t, 30)
	defer func() {
		if store != nil {
			_ = store.Close()
		}
	}()
	b := trendFixture(epoch)
	b.FullProjection = true
	b.Policy = strings.Repeat("p", 128)
	b.Domains = nil
	for i := 0; i < 17518; i++ {
		d := TrendDomain{Namespace: fmt.Sprintf("space-%03d", i%603), Rule: fmt.Sprintf("rule-%02d", i/603), Generation: strings.Repeat("g", 64), Complete: true, CachedPopulation: true, SourceAt: epoch, EvidenceAt: epoch, SourceStatus: "available"}
		if i < 5724 {
			level := "low"
			if i < 3545 {
				level = "high"
			} else if i < 5275 {
				level = "medium"
			}
			d.Signals = []TrendSignal{{ID: "sample", Severity: level, IdentityKnown: true}}
		}
		b.Domains = append(b.Domains, d)
	}
	if err := store.AppendTrends(b); err != nil {
		t.Fatal(err)
	}
	state := retainedTrend(t, store, b.Context)
	verbose, err := json.Marshal(state)
	if err != nil {
		t.Fatal(err)
	}
	actual, _ := checkRotatedHours(t, store, b.Context, 0)
	if len(verbose) <= trendStateMaxBytes || actual > trendStateMaxBytes || len(state.Domains) != len(b.Domains) || state.Diagnostics.CapLosses != 0 {
		t.Fatal(len(verbose), actual, len(state.Domains), state.Diagnostics.CapLosses)
	}
	t.Logf("legacy-shaped reduced state %d bytes; stored compact %d", len(verbose), actual)
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	store, err = OpenReal(path, 30)
	if err != nil {
		t.Fatal(err)
	}
	q := TrendQuery{Context: b.Context, From: epoch, To: epoch.Add(time.Hour), AsOf: epoch.Add(time.Minute)}
	out, err := store.QueryTrends(q)
	if err != nil {
		t.Fatal(err)
	}
	counts := out.Severity[0].Points[0].Counts
	if counts == nil || counts.High != 3545 || counts.Medium != 1730 || counts.Low != 449 {
		t.Fatal(counts)
	}
	if !reflect.DeepEqual(state, retainedTrend(t, store, b.Context)) {
		t.Fatal("reopen changed evidence")
	}
	// Make the compact domains themselves exceed the real ceiling. A rejection
	// must not install a partial baseline or create an hour for this attempt.
	b.At = b.At.Add(time.Hour)
	for i := range b.Domains {
		d := &b.Domains[i]
		d.Generation = strings.Repeat("z", 128)
		d.PolicyFingerprint = strings.Repeat("q", 64)
		if len(d.Signals) > 0 {
			d.Signals[0].ResourceUID = strings.Repeat("u", 512)
		}
	}
	err = store.AppendTrends(b)
	detail, ok := err.(*gateError)
	if !ok || detail.reason != "reducer_domain_bytes" || detail.actual <= detail.limit {
		t.Fatalf("unexpected gate: %+v", err)
	}
	preserved, _ := checkRotatedHours(t, store, b.Context, 0)
	if preserved != actual || !reflect.DeepEqual(state, retainedTrend(t, store, b.Context)) {
		t.Fatal("over-cap append changed baseline or accounting")
	}

}
func TestCompactStateLegacyDBReopensAndCompares(t *testing.T) {
	store, path := trendStore(t, 30)
	defer func() {
		if store != nil {
			_ = store.Close()
		}
	}()
	b := trendFixture(epoch, TrendSignal{ID: "one", Severity: "high"})
	b.FullProjection = true
	b.Domains[0].SourceStatus = "available"
	if err := store.AppendTrends(b); err != nil {
		t.Fatal(err)
	}
	state := retainedTrend(t, store, b.Context)
	legacy, err := json.Marshal(state)
	if err != nil {
		t.Fatal(err)
	}
	if err = store.db.Update(func(tx *bolt.Tx) error {
		root := tx.Bucket(trendBucket)
		ctx := root.Bucket(signalContextKey(b.Context))
		n := number(ctx.Get(contextBytesKey))
		delta := len(legacy) - len(ctx.Get([]byte("current")))
		if err := ctx.Put([]byte("current"), legacy); err != nil {
			return err
		}
		return putContextBytes(root, ctx, n, n+int64(delta))
	}); err != nil {
		t.Fatal(err)
	}
	if err = store.Close(); err != nil {
		t.Fatal(err)
	}
	store, err = OpenReal(path, 30)
	if err != nil {
		t.Fatal(err)
	}
	actual, _ := checkRotatedHours(t, store, b.Context, 0)
	if actual != int64(len(legacy)) {
		t.Fatal("open rewrote legacy state")
	}
	b.At = b.At.Add(time.Hour)
	b.Domains[0].SourceAt = b.At
	b.Domains[0].Signals[0].Severity = "medium"
	if err = store.AppendTrends(b); err != nil {
		t.Fatal(err)
	}
	checkRotatedHours(t, store, b.Context, 0, 1)
	out, err := store.QueryTrends(TrendQuery{Context: b.Context, From: b.At, To: b.At.Add(time.Hour), AsOf: b.At.Add(time.Minute)})
	if err != nil {
		t.Fatal(err)
	}
	pt := out.Severity[0].Points[0]
	if pt.Counts == nil || pt.Counts.Medium != 1 || pt.ConfirmedChanges != 1 || pt.FirstSeen != 0 {
		t.Fatal(pt)
	}
}
