package dataplane

import (
	"context"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

func TestWorkScheduler_ReverseSlotCompletion(t *testing.T) {
	names := []string{"first", "second", "third"}
	s := newWorkScheduler(len(names))
	var releases []func()
	for _, ns := range names {
		key := workKey{Cluster: "c1", Namespace: ns}
		_, release, err := s.acquireSlot(key.Cluster, WorkPriorityCritical, context.Background(), key, &inFlight{})
		if err != nil {
			t.Fatal(err)
		}
		releases = append(releases, release)
	}
	for i := len(releases) - 1; i >= 0; i-- {
		releases[i]()
		runners := s.lanes["c1"].runners
		if len(runners) != i {
			t.Fatalf("after release %d: got %d runners", i, len(runners))
		}
		for j, r := range runners {
			if r.key.Namespace != names[j] {
				t.Fatalf("runner %d: got %q, want %q", j, r.key.Namespace, names[j])
			}
		}
	}
}

type cancelDuringGrantContext struct {
	context.Context
	cancel context.CancelFunc
	armed  atomic.Bool
}

func (c *cancelDuringGrantContext) Done() <-chan struct{} {
	// Once the waiter is blocked, WithCancel reads Done while the grant
	// holds the scheduler lock, after the queue's cancellation check.
	if c.armed.Swap(false) {
		c.cancel()
	}
	return c.Context.Done()
}

func TestWorkScheduler_CancelDuringGrantRestoresCapacity(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := newWorkScheduler(2)
		acquire := func(ns string) func() {
			t.Helper()
			key := workKey{Cluster: "c1", Namespace: ns}
			_, release, err := s.acquireSlot(key.Cluster, WorkPriorityCritical, context.Background(), key, &inFlight{})
			if err != nil {
				t.Fatal(err)
			}
			return release
		}
		first, second := acquire("first"), acquire("second")
		parent, cancel := context.WithCancel(context.Background())
		defer cancel()
		ctx := &cancelDuringGrantContext{Context: parent, cancel: cancel}
		result := make(chan error, 1)
		go func() {
			result <- s.Run(ctx, WorkPriorityCritical, workKey{Cluster: "c1", Namespace: "waiting"}, func(context.Context) error {
				t.Error("canceled grant ran work")
				return nil
			})
		}()
		synctest.Wait()
		if got := s.ClusterPressureSnapshot("c1"); got.Queued != 1 {
			t.Fatalf("before grant: %+v", got)
		}
		ctx.armed.Store(true)
		first()
		if err := <-result; err != context.Canceled {
			t.Fatalf("grant returned %v, want cancellation", err)
		}
		second()
		if got := s.ClusterPressureSnapshot("c1"); got.Running != 0 || got.Queued != 0 {
			t.Fatalf("leaked grant: %+v", got)
		}
		a, b := acquire("a"), acquire("b")
		if got := s.ClusterPressureSnapshot("c1"); got.Running != 2 {
			t.Fatalf("capacity not restored: %+v", got)
		}
		b()
		a()
	})
}

func TestWorkScheduler_CancelWhilePreemptedVictimDrains(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := newWorkScheduler(1)
		started, preempted, finish := make(chan struct{}), make(chan struct{}), make(chan struct{})
		victim := make(chan error, 1)
		go func() {
			victim <- s.Run(context.Background(), WorkPriorityLow, workKey{Cluster: "c1", Namespace: "low"}, func(ctx context.Context) error {
				close(started)
				<-ctx.Done()
				close(preempted)
				<-finish
				return ctx.Err()
			})
		}()
		<-started
		ctx, cancel := context.WithCancel(context.Background())
		caller := make(chan error, 1)
		go func() {
			caller <- s.Run(ctx, WorkPriorityCritical, workKey{Cluster: "c1", Namespace: "high"}, func(context.Context) error {
				t.Error("caller ran before victim finished")
				return nil
			})
		}()
		<-preempted
		cancel()
		synctest.Wait()
		select {
		case err := <-caller:
			if err != context.Canceled {
				t.Errorf("caller returned %v, want cancellation", err)
			}
		default:
			t.Error("canceled caller still waiting for victim")
		}
		if got := s.ClusterPressureSnapshot("c1"); got.Running != 1 || got.Queued != 0 {
			t.Errorf("while victim drains: %+v", got)
		}
		close(finish)
		if err := <-victim; err != context.Canceled {
			t.Fatalf("victim returned %v, want cancellation", err)
		}
		if got := s.ClusterPressureSnapshot("c1"); got.Running != 0 || got.Queued != 0 {
			t.Fatalf("after victim exited: %+v", got)
		}
	})
}

func TestWorkScheduler_StatsRecordRunDuration(t *testing.T) {
	s := newWorkScheduler(2)
	ctx := context.Background()
	key := workKey{Cluster: "c1", Class: WorkClassSnapshot, Kind: ResourceKindPods, Namespace: "ns"}

	err := s.Run(ctx, WorkPriorityCritical, key, func(runCtx context.Context) error {
		time.Sleep(20 * time.Millisecond)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	st := s.StatsSnapshot()
	if len(st.ByPriority) != 1 || st.ByPriority[0].Priority != WorkPriorityCritical {
		t.Fatalf("stats: %+v", st.ByPriority)
	}
	if st.ByPriority[0].Runs != 1 || st.ByPriority[0].Total < 15*time.Millisecond {
		t.Fatalf("expected at least ~20ms total, got %+v", st.ByPriority[0])
	}
	if len(st.ByKind) != 1 || st.ByKind[0].Kind != ResourceKindPods {
		t.Fatalf("by kind: %+v", st.ByKind)
	}
}

func TestWorkScheduler_PreemptsLowerPriority(t *testing.T) {
	s := newWorkScheduler(1)
	ctx := context.Background()

	var lowRunning atomic.Bool
	var lowDone sync.WaitGroup
	lowDone.Add(1)

	keyLow := workKey{Cluster: "c1", Class: WorkClassSnapshot, Kind: ResourceKindNodes, Namespace: ""}
	go func() {
		_ = s.Run(ctx, WorkPriorityLow, keyLow, func(runCtx context.Context) error {
			lowRunning.Store(true)
			<-runCtx.Done()
			lowDone.Done()
			return runCtx.Err()
		})
	}()

	deadline := time.Now().Add(2 * time.Second)
	for !lowRunning.Load() && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	if !lowRunning.Load() {
		t.Fatal("low work did not start")
	}

	keyHi := workKey{Cluster: "c1", Class: WorkClassSnapshot, Kind: ResourceKindNamespaces, Namespace: ""}
	err := s.Run(ctx, WorkPriorityCritical, keyHi, func(runCtx context.Context) error {
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}

	lowDone.Wait()
	if s.StatsSnapshot().Preemptions == 0 {
		t.Fatal("expected at least one preemption")
	}
}

func TestLiveWorkSnapshot_QueuedAndRunning(t *testing.T) {
	s := newWorkScheduler(1)
	ctx := context.Background()

	unblock := make(chan struct{})
	keyRun := workKey{Cluster: "c1", Class: WorkClassSnapshot, Kind: ResourceKindPods, Namespace: "ns"}
	go func() {
		_ = s.Run(ctx, WorkPriorityCritical, keyRun, func(runCtx context.Context) error {
			<-unblock
			return nil
		})
	}()

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		snap := s.LiveWorkSnapshot(time.Now())
		if len(snap.Running) == 1 && len(snap.Queued) == 0 {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}

	keyWait := workKey{Cluster: "c1", Class: WorkClassSnapshot, Kind: ResourceKindDeployments, Namespace: "ns"}
	var secondErr error
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		secondErr = s.Run(ctx, WorkPriorityCritical, keyWait, func(runCtx context.Context) error {
			return nil
		})
	}()

	time.Sleep(50 * time.Millisecond)
	snap := s.LiveWorkSnapshot(time.Now())
	if len(snap.Running) != 1 || len(snap.Queued) != 1 {
		t.Fatalf("running=%d queued=%d: running=%+v queued=%+v", len(snap.Running), len(snap.Queued), snap.Running, snap.Queued)
	}
	if snap.Running[0].Kind != string(ResourceKindPods) {
		t.Fatalf("running row: %+v", snap.Running[0])
	}
	if snap.Queued[0].Kind != string(ResourceKindDeployments) {
		t.Fatalf("queued row: %+v", snap.Queued[0])
	}
	if snap.Queued[0].WaitMs <= 0 {
		t.Fatalf("expected positive queue wait on queued row, got %d", snap.Queued[0].WaitMs)
	}
	if snap.Running[0].RunningMs <= 0 {
		t.Fatalf("expected positive running ms, got %d", snap.Running[0].RunningMs)
	}
	close(unblock)
	wg.Wait()
	if secondErr != nil {
		t.Fatal(secondErr)
	}
}

func TestLiveWorkSnapshot_WorkSourceFromContext(t *testing.T) {
	s := newWorkScheduler(1)
	ctx := ContextWithWorkSource(context.Background(), WorkSourceObserver)
	unblock := make(chan struct{})
	key := workKey{Cluster: "c1", Class: WorkClassSnapshot, Kind: ResourceKindNodes, Namespace: ""}
	go func() {
		_ = s.Run(ctx, WorkPriorityLow, key, func(runCtx context.Context) error {
			<-unblock
			return nil
		})
	}()
	time.Sleep(30 * time.Millisecond)
	snap := s.LiveWorkSnapshot(time.Now())
	if len(snap.Running) != 1 {
		t.Fatalf("expected 1 running, got %+v", snap)
	}
	if snap.Running[0].Source != WorkSourceObserver {
		t.Fatalf("source: got %q want %q", snap.Running[0].Source, WorkSourceObserver)
	}
	close(unblock)
}
