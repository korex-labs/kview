package dataplane

import (
	"errors"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	bolt "go.etcd.io/bbolt"
	bbolterrors "go.etcd.io/bbolt/errors"
)

func TestSignalScopedReplacementRollbackAndReopen(t *testing.T) {
	path := t.TempDir() + "/signals.bbolt"
	open := func() *boltSnapshotPersistence {
		t.Helper()
		store, err := openBoltSnapshotPersistence(path)
		if err != nil {
			t.Fatal(err)
		}
		return store
	}
	store := open()
	defer func() { _ = store.Close() }()
	reopen := func() {
		t.Helper()
		if err := store.Close(); err != nil {
			t.Fatal(err)
		}
		store = open()
	}
	now := time.Now().Unix()
	h := SignalHistoryRecord{FirstSeenAt: now, LastSeenAt: now, SeenCount: 1, ObservedDays: []int64{signalObservedDay(now)}}
	a := SignalAcknowledgementRecord{AcknowledgedAt: now, UpdatedAt: now, Comment: "original"}
	history := map[string]SignalHistoryRecord{"a": h, "b": h, "c": h}
	acks := map[string]SignalAcknowledgementRecord{"a": a, "b": a, "c": a}
	for _, cluster := range []string{"ctx", "ctx2"} {
		if err := store.UpsertSignalHistory(cluster, history); err != nil {
			t.Fatal(err)
		}
		for key, rec := range acks {
			if err := store.UpsertSignalAcknowledgement(cluster, key, rec); err != nil {
				t.Fatal(err)
			}
		}
	}
	check := func(cluster string, wantH map[string]SignalHistoryRecord, wantA map[string]SignalAcknowledgementRecord) {
		t.Helper()
		gotH, err := store.LoadSignalHistory(cluster)
		if err != nil || !reflect.DeepEqual(gotH, wantH) {
			t.Fatalf("%s history: %+v, %v; want %+v", cluster, gotH, err, wantH)
		}
		gotA, err := store.LoadSignalAcknowledgements(cluster)
		if err != nil || !reflect.DeepEqual(gotA, wantA) {
			t.Fatalf("%s acknowledgements: %+v, %v; want %+v", cluster, gotA, err, wantA)
		}
	}
	m := &manager{persistence: store}
	// bbolt rejects Put after the old prefix has already been deleted.
	bad := strings.Repeat("x", bolt.MaxKeySize+1)
	if result, err := m.ImportSignalHistory("ctx", map[string]SignalHistoryRecord{bad: h}, "replaceSections"); !errors.Is(err, bbolterrors.ErrKeyTooLarge) || result != (SignalHistoryImportResult{}) {
		t.Fatalf("history rollback: %+v, %v", result, err)
	}
	if result, err := m.ImportSignalAcknowledgements("ctx", map[string]SignalAcknowledgementRecord{bad: a}, "replaceSections"); !errors.Is(err, bbolterrors.ErrKeyTooLarge) || result != (SignalAcknowledgementImportResult{}) {
		t.Fatalf("ack rollback: %+v, %v", result, err)
	}
	if !reflect.DeepEqual(m.ExportSignalHistory("ctx"), history) || !reflect.DeepEqual(m.ExportSignalAcknowledgements("ctx"), acks) {
		t.Fatal("failed replacement changed mirrors")
	}
	reopen()
	check("ctx", history, acks)
	check("ctx2", history, acks)
	m = &manager{persistence: store}
	if n, err := m.ResetSignalHistory("ctx", "b"); err != nil || n != 1 {
		t.Fatalf("single reset: %d, %v", n, err)
	}
	check("ctx", map[string]SignalHistoryRecord{"a": h, "c": h}, acks)
	if n, err := m.ResetSignalHistory("ctx", ""); err != nil || n != 2 {
		t.Fatalf("full reset: %d, %v", n, err)
	}
	if result, err := m.ImportSignalAcknowledgements("ctx", nil, "replaceSections"); err != nil || result.Replaced != 3 {
		t.Fatalf("empty replacement: %+v, %v", result, err)
	}
	reopen()
	check("ctx", map[string]SignalHistoryRecord{}, map[string]SignalAcknowledgementRecord{})
	check("ctx2", history, acks)
	m = &manager{persistence: store}
	if _, err := m.ImportSignalHistory("ctx", history, "replaceSections"); err != nil {
		t.Fatal(err)
	}
	if _, err := m.ImportSignalAcknowledgements("ctx", map[string]SignalAcknowledgementRecord{"new": a}, "replaceSections"); err != nil {
		t.Fatal(err)
	}
	check("ctx", history, map[string]SignalAcknowledgementRecord{"new": a})
	if result, err := m.ImportSignalHistory("ctx", nil, "replaceSections"); err != nil || result.Replaced != 3 {
		t.Fatalf("empty history replacement: %+v, %v", result, err)
	}
	reopen()
	check("ctx", map[string]SignalHistoryRecord{}, map[string]SignalAcknowledgementRecord{"new": a})
	check("ctx2", history, acks)
}

func TestSignalTransactionsWithoutPersistence(t *testing.T) {
	m := &manager{}
	if _, err := m.AcknowledgeSignal("ctx", SignalAcknowledgementRequest{HistoryKey: "a"}); err != nil {
		t.Fatal(err)
	}
	item := m.attachSignalHistory("ctx", time.Now(), ClusterDashboardSignal{HistoryKey: "a"})[0]
	if !item.Acknowledged || item.FirstSeenAt == 0 {
		t.Fatalf("memory-only attach: %+v", item)
	}
	if err := m.UnacknowledgeSignal("ctx", "a"); err != nil || len(m.ExportSignalAcknowledgements("ctx")) != 0 {
		t.Fatalf("memory-only unack: %v", err)
	}
	if n, err := m.ResetSignalHistory("ctx", ""); err != nil || n != 1 || len(m.ExportSignalHistory("ctx")) != 0 {
		t.Fatalf("memory-only reset: %d, %v", n, err)
	}
}

func TestSignalFailedWritesPreserveMirrors(t *testing.T) {
	store, err := openBoltSnapshotPersistence(t.TempDir() + "/signals.bbolt")
	if err != nil {
		t.Fatal(err)
	}
	m := &manager{persistence: store}
	req := SignalAcknowledgementRequest{HistoryKey: "a", Comment: "original"}
	if _, err := m.AcknowledgeSignal("ctx", req); err != nil {
		_ = store.Close()
		t.Fatal(err)
	}
	m.attachSignalHistory("ctx", time.Now(), ClusterDashboardSignal{HistoryKey: "a"})
	beforeA, beforeH := m.ExportSignalAcknowledgements("ctx"), m.ExportSignalHistory("ctx")
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	req.Comment = "failed"
	if _, err := m.AcknowledgeSignal("ctx", req); err == nil || !reflect.DeepEqual(m.ExportSignalAcknowledgements("ctx"), beforeA) {
		t.Fatalf("failed ack changed mirror or returned no error: %v", err)
	}
	if err := m.UnacknowledgeSignal("ctx", "a"); err == nil || !reflect.DeepEqual(m.ExportSignalAcknowledgements("ctx"), beforeA) {
		t.Fatalf("failed unack changed mirror or returned no error: %v", err)
	}
	for _, key := range []string{"a", ""} {
		if n, err := m.ResetSignalHistory("ctx", key); err == nil || n != 0 || !reflect.DeepEqual(m.ExportSignalHistory("ctx"), beforeH) {
			t.Fatalf("failed reset %q: %d, %v", key, n, err)
		}
	}
	if _, err := m.AcknowledgeSignal("cold", req); err == nil || m.signalAck["cold"] != nil {
		t.Fatal("failed load installed a cold acknowledgement mirror")
	}
	if _, err := m.ResetSignalHistory("cold", ""); err == nil || m.signalHistory["cold"] != nil {
		t.Fatal("failed load installed a cold history mirror")
	}
}

type gatedSignalStore struct {
	snapshotPersistence
	block            string
	entered, release chan struct{}
}

func (s *gatedSignalStore) gate(cluster, operation string) {
	if cluster == "ctx" && operation == s.block {
		close(s.entered)
		<-s.release
	}
}

func (s *gatedSignalStore) UpsertSignalAcknowledgement(cluster, key string, rec SignalAcknowledgementRecord) error {
	s.gate(cluster, "ack")
	return s.snapshotPersistence.UpsertSignalAcknowledgement(cluster, key, rec)
}

func (s *gatedSignalStore) DeleteSignalAcknowledgement(cluster, key string) error {
	s.gate(cluster, "unack")
	return s.snapshotPersistence.DeleteSignalAcknowledgement(cluster, key)
}

func (s *gatedSignalStore) UpsertSignalHistory(cluster string, records map[string]SignalHistoryRecord) error {
	s.gate(cluster, "attach")
	return s.snapshotPersistence.UpsertSignalHistory(cluster, records)
}

func (s *gatedSignalStore) LoadSignalHistory(cluster string) (map[string]SignalHistoryRecord, error) {
	rows, err := s.snapshotPersistence.LoadSignalHistory(cluster)
	s.gate(cluster, "load")
	return rows, err
}

func TestSignalConcurrentAckUnackAndAttachReset(t *testing.T) {
	for _, op := range []string{"ack", "unack", "attach", "load"} {
		t.Run(op, func(t *testing.T) {
			store, err := openBoltSnapshotPersistence(t.TempDir() + "/signals.bbolt")
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = store.Close() }()
			gate := &gatedSignalStore{snapshotPersistence: store, block: op, entered: make(chan struct{}), release: make(chan struct{})}
			release := sync.OnceFunc(func() { close(gate.release) })
			defer release()
			m := &manager{persistence: gate}
			req := SignalAcknowledgementRequest{HistoryKey: "a"}
			ack := func() error { _, err := m.AcknowledgeSignal("ctx", req); return err }
			unack := func() error { return m.UnacknowledgeSignal("ctx", "a") }
			first, second := ack, unack
			switch op {
			case "unack":
				if err := ack(); err != nil {
					t.Fatal(err)
				}
				first, second = unack, ack
			case "attach", "load":
				first = func() error {
					m.attachSignalHistory("ctx", time.Now(), ClusterDashboardSignal{HistoryKey: "a"})
					return nil
				}
				second = func() error { _, err := m.ResetSignalHistory("ctx", ""); return err }
			}
			done := make(chan error, 2)
			go func() { done <- first() }()
			startupAwait(t, gate.entered)
			started := make(chan struct{})
			go func() { close(started); done <- second() }()
			startupAwait(t, started)
			other := make(chan error, 1)
			go func() { _, err := m.AcknowledgeSignal("other", req); other <- err }()
			if err := startupAwait(t, other); err != nil {
				t.Fatal(err)
			}
			select {
			case err := <-done:
				t.Fatalf("same-context operation passed blocked %s: %v", op, err)
			default:
			}
			release()
			for range 2 {
				if err := startupAwait(t, done); err != nil {
					t.Fatal(err)
				}
			}
			acks, err := store.LoadSignalAcknowledgements("ctx")
			if err != nil || (len(acks) == 1) != (op == "unack") || !reflect.DeepEqual(acks, m.ExportSignalAcknowledgements("ctx")) {
				t.Fatalf("ack order: %+v, %v", acks, err)
			}
			history, err := store.LoadSignalHistory("ctx")
			if err != nil || len(history) != 0 || len(m.ExportSignalHistory("ctx")) != 0 {
				t.Fatalf("reset lost: %+v, %v", history, err)
			}
		})
	}
}
