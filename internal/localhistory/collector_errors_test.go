package localhistory

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"testing"
	"time"
)

func TestCanonicalReducerReportsDomainByteGate(t *testing.T) {
	store, _ := trendStore(t, 30)
	defer func() {
		if err := store.Close(); err != nil {
			t.Error(err)
		}
	}()
	rows := make([]TrendSignal, 15000)
	uid := strings.Repeat("u", 512)
	for i := range rows {
		rows[i] = TrendSignal{ID: fmt.Sprint(i), ResourceUID: uid, Severity: "low"}
	}
	batch := trendFixture(epoch, rows...)
	batch.FullProjection = true
	err := store.AppendTrends(batch)
	var detail *gateError
	if !errors.As(err, &detail) || detail.reason != "reducer_domain_bytes" || detail.actual <= detail.limit {
		t.Fatalf("unexpected gate %+v", detail)
	}
}

func TestCollectorLogThrottleIsOperationAndReasonScoped(t *testing.T) {
	var buf bytes.Buffer
	c := &Collector{logger: slog.New(slog.NewJSONHandler(&buf, nil))}
	fail := errors.New("private-path")
	c.record(epoch, "prune", fail)
	c.record(epoch, "append", fail)
	c.record(epoch, "append", gate("decode_payload", fail))
	c.record(epoch.Add(time.Minute), "append", fail)
	c.record(epoch.Add(5*time.Minute), "append", fail)
	c.record(epoch.Add(6*time.Minute), "append", nil)
	if c.Status().LastError == "" {
		t.Fatal("append masked prune failure")
	}
	c.record(epoch.Add(7*time.Minute), "prune", nil)
	raw := buf.String()
	if strings.Count(raw, "history collector failed") != 4 || strings.Count(raw, "history collector recovered") != 2 || strings.Contains(raw, "private-path") || c.Status().LastError != "" {
		t.Fatal(raw, c.Status())
	}
}

func TestCollectorRetainedGateLogAndRecovery(t *testing.T) {
	store, _ := trendStore(t, 30)
	defer func() {
		if err := store.Close(); err != nil {
			t.Error(err)
		}
	}()
	source := &publicationCollectorSource{namespaces: []string{"private-namespace"}, active: map[string]bool{"private-namespace": true}, revision: map[string]uint64{}}
	var buf bytes.Buffer
	c := &Collector{store: store, source: source, logger: slog.New(slog.NewJSONHandler(&buf, nil)), config: Config{Enabled: true, QueryContext: "private-context", SignalEpoch: "private-epoch"}}
	if err := c.bindPublications(); err != nil {
		t.Fatal(err)
	}
	defer c.publicationRelease()
	appendSample := func() {
		c.consumePublication(context.Background(), Publication{Context: c.config.QueryContext, Epoch: c.config.SignalEpoch})
	}
	appendSample()
	last := c.Status().LastSuccess
	if last.IsZero() {
		t.Fatal(c.Status())
	}
	high := func() int {
		h := last.Truncate(time.Hour)
		res, err := store.QueryTrends(TrendQuery{Context: c.config.QueryContext, From: h, To: h.Add(time.Hour), AsOf: time.Now().UTC()})
		if err != nil {
			t.Fatal(err)
		}
		return publicationHigh(res)
	}
	if high() != 1 {
		t.Fatal("missing baseline")
	}
	source.active["private-namespace"] = false
	source.revision["private-namespace"]++
	store.retainedLimit = 1
	appendSample()
	appendSample()
	c.record(time.Now().UTC(), "prune", nil)
	if c.Status().LastError == "" || !last.Equal(c.Status().LastSuccess) || high() != 1 {
		t.Fatal("prune masked failure or rejected write changed totals")
	}
	raw := strings.TrimSpace(buf.String())
	var event struct {
		Operation, Reason string
		ContextID         string `json:"context_id"`
		Actual, Limit     int64
	}
	if err := json.Unmarshal([]byte(raw), &event); err != nil {
		t.Fatal(err)
	}
	if event.Operation != "append" || event.Reason != "retained_bytes" || event.Actual <= event.Limit || event.Limit != 1 || len(event.ContextID) != 16 || strings.Contains(raw, "private-") {
		t.Fatal(raw)
	}
	t.Log(raw)
	buf.Reset()
	store.retainedLimit = 0
	appendSample()
	appendSample()
	if strings.Count(buf.String(), "history collector recovered") != 1 || c.Status().LastError != "" || high() != 0 {
		t.Fatal("failed recovery", buf.String(), c.Status())
	}
}
