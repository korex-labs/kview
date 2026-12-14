package dataplane

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/korex-labs/kview/v5/internal/cluster"
	"github.com/korex-labs/kview/v5/internal/kube/dto"
	bolt "go.etcd.io/bbolt"
	bbolterrors "go.etcd.io/bbolt/errors"
)

type persistenceFailingClientsProvider struct{}

func (persistenceFailingClientsProvider) GetClientsForContext(context.Context, string) (*cluster.Clients, string, error) {
	return nil, "", errors.New("cluster unavailable")
}

func TestBoltSnapshotPersistenceRoundTripAndIndexesNames(t *testing.T) {
	store, err := openBoltSnapshotPersistence(t.TempDir() + "/cache.bbolt")
	if err != nil {
		t.Fatalf("open persistence: %v", err)
	}
	defer func() { _ = store.Close() }()

	observed := time.Now().UTC().Add(-time.Minute)
	snap := PodsSnapshot{
		Items: []dto.PodListItemDTO{{
			Name:               "api-7f",
			Namespace:          "app",
			ListHealthHint:     "problem",
			ListStatus:         "CrashLoopBackOff",
			ListSignalSeverity: "high",
			ListSignalCount:    2,
		}},
		Meta: SnapshotMetadata{
			ObservedAt:   observed,
			Freshness:    FreshnessClassHot,
			Coverage:     CoverageClassFull,
			Degradation:  DegradationClassNone,
			Completeness: CompletenessClassComplete,
		},
	}
	if err := store.Save("ctx", ResourceKindPods, "app", snap); err != nil {
		t.Fatalf("save snapshot: %v", err)
	}

	var got PodsSnapshot
	ok, err := store.Load("ctx", ResourceKindPods, "app", &got)
	if err != nil {
		t.Fatalf("load snapshot: %v", err)
	}
	if !ok || len(got.Items) != 1 || got.Items[0].Name != "api-7f" {
		t.Fatalf("loaded snapshot = ok %v snap %+v", ok, got)
	}

	rows := searchRowsFromSnapshot("ctx", ResourceKindPods, "app", got)
	if len(rows) != 1 || rows[0].Name != "api-7f" || rows[0].Namespace != "app" || rows[0].SignalSeverity != "high" || rows[0].SignalCount != 2 || !rows[0].NeedsAttention {
		t.Fatalf("search rows = %+v", rows)
	}

	indexRows, err := store.SearchNamePrefix("api", 10)
	if err != nil {
		t.Fatalf("search index: %v", err)
	}
	if len(indexRows) != 1 || indexRows[0].Kind != string(ResourceKindPods) || indexRows[0].Name != "api-7f" {
		t.Fatalf("index rows = %+v", indexRows)
	}
	containsRows, err := store.SearchName("ctx", "7F", 10, 0)
	if err != nil {
		t.Fatalf("search contains index: %v", err)
	}
	if len(containsRows) != 1 || containsRows[0].Name != "api-7f" {
		t.Fatalf("contains rows = %+v", containsRows)
	}
	namespaceRows, err := store.SearchName("ctx", "app high", 10, 0)
	if err != nil {
		t.Fatalf("search enriched fields: %v", err)
	}
	if len(namespaceRows) != 1 || namespaceRows[0].Name != "api-7f" || namespaceRows[0].MatchReason != "namespace" {
		t.Fatalf("enriched rows = %+v", namespaceRows)
	}
}

func TestPersistenceSnapshotRelationshipSidecarRoundTrip(t *testing.T) {
	path := filepath.Join(t.TempDir(), "cache.bbolt")
	store, err := openBoltSnapshotPersistence(path)
	if err != nil {
		t.Fatalf("open persistence: %v", err)
	}
	snap := PodsSnapshot{
		Items: []dto.PodListItemDTO{{Name: "api-0", Namespace: "apps"}},
		Meta:  SnapshotMetadata{ObservedAt: time.Now().UTC()},
		RelationshipMetadata: &dto.ResourceRelationshipSnapshotMetadata{
			Version: dto.ResourceRelationshipSnapshotMetadataVersion,
			FamilyCoverage: map[dto.ResourceRelationshipFamily]dto.ResourceRelationshipCoverageDTO{
				dto.ResourceRelationshipFamilyOwner: {Coverage: dto.ResourceRelationshipCoverageFull, Completeness: dto.ResourceRelationshipCompletenessComplete},
			},
			SourceItems: 1, EvidenceRecords: 1,
		},
		Relationships: []dto.ResourceRelationshipRecord{{
			Version: dto.ResourceRelationshipRecordVersion,
			Resource: dto.ResourceIdentityDTO{
				Version: "v1", Resource: "pods", Kind: "Pod", Scope: dto.ResourceScopeNamespaced, Namespace: "apps", Name: "api-0", UID: "pod-uid",
			},
			Coverage: dto.ResourceRelationshipCoverageDTO{Coverage: dto.ResourceRelationshipCoverageFull, Completeness: dto.ResourceRelationshipCompletenessComplete},
		}},
	}
	if err := store.Save("ctx", ResourceKindPods, "apps", snap); err != nil {
		t.Fatalf("save snapshot: %v", err)
	}
	if err := store.Close(); err != nil {
		t.Fatalf("close persistence: %v", err)
	}

	store, err = openBoltSnapshotPersistence(path)
	if err != nil {
		t.Fatalf("reopen persistence: %v", err)
	}
	defer func() { _ = store.Close() }()
	var got PodsSnapshot
	ok, err := store.Load("ctx", ResourceKindPods, "apps", &got)
	if err != nil {
		t.Fatalf("load snapshot: %v", err)
	}
	if !ok || !reflect.DeepEqual(got.Relationships, snap.Relationships) || !reflect.DeepEqual(got.RelationshipMetadata, snap.RelationshipMetadata) {
		t.Fatalf("persisted relationship envelope ok=%v got=%+v/%+v want=%+v/%+v", ok, got.Relationships, got.RelationshipMetadata, snap.Relationships, snap.RelationshipMetadata)
	}
}

func TestBoltSnapshotPersistenceMigrationFreshDB(t *testing.T) {
	path := t.TempDir() + "/cache.bbolt"
	store, err := openBoltSnapshotPersistence(path)
	if err != nil {
		t.Fatalf("open persistence: %v", err)
	}
	defer func() { _ = store.Close() }()
	ms := store.MigrationStatus()
	if ms.ToVersion != dataplaneSchemaVersionCurrent {
		t.Fatalf("fresh DB schema version = %d, want %d", ms.ToVersion, dataplaneSchemaVersionCurrent)
	}
	if !ms.Applied {
		t.Fatalf("fresh DB should apply initial schema migration: %+v", ms)
	}
}

func TestBoltSnapshotPersistenceMigrationRollbackOnSchemaCollision(t *testing.T) {
	path := filepath.Join(t.TempDir(), "cache.bbolt")
	open := func() *bolt.DB {
		t.Helper()
		db, err := bolt.Open(path, 0o600, &bolt.Options{Timeout: time.Second})
		if err != nil {
			t.Fatal(err)
		}
		return db
	}
	db := open()
	// A nested bucket at the schema key rejects Put after the migration creates the other buckets.
	err := db.Update(func(tx *bolt.Tx) error {
		if _, err := tx.CreateBucket(dataplaneSnapshotBucket); err != nil {
			return err
		}
		meta, err := tx.CreateBucket(dataplaneMetaBucket)
		if err != nil {
			return err
		}
		_, err = meta.CreateBucket(dataplaneSchemaKey)
		return err
	})
	if closeErr := db.Close(); closeErr != nil || err != nil {
		t.Fatalf("seed: %v, close: %v", err, closeErr)
	}
	store, err := openBoltSnapshotPersistence(path)
	if store != nil {
		_ = store.Close()
		t.Fatal("unexpected store after failed migration")
	}
	if !errors.Is(err, bbolterrors.ErrIncompatibleValue) {
		t.Fatalf("migration error: %v", err)
	}
	db = open()
	defer func() { _ = db.Close() }()
	if err := db.View(func(tx *bolt.Tx) error {
		meta := tx.Bucket(dataplaneMetaBucket)
		if tx.Bucket(dataplaneSnapshotBucket) == nil || meta == nil || meta.Bucket(dataplaneSchemaKey) == nil {
			return errors.New("original buckets lost after rollback")
		}
		if tx.Bucket(dataplaneSearchBucket) != nil || tx.Bucket(dataplaneSignalAckBucket) != nil {
			return errors.New("partial migration persisted after reopen")
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func TestBoltSnapshotPersistenceMigrationFromV1(t *testing.T) {
	path := t.TempDir() + "/cache.bbolt"
	db, err := bolt.Open(path, 0o600, &bolt.Options{Timeout: time.Second})
	if err != nil {
		t.Fatalf("seed v1 open: %v", err)
	}
	if err := db.Update(func(tx *bolt.Tx) error {
		for _, bucket := range [][]byte{dataplaneSnapshotBucket, dataplaneSearchBucket, dataplaneCellIndexBucket, dataplaneSignalBucket} {
			if _, err := tx.CreateBucketIfNotExists(bucket); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		_ = db.Close()
		t.Fatalf("seed v1 buckets: %v", err)
	}
	_ = db.Close()

	store, err := openBoltSnapshotPersistence(path)
	if err != nil {
		t.Fatalf("open migrated persistence: %v", err)
	}
	defer func() { _ = store.Close() }()
	ms := store.MigrationStatus()
	if ms.FromVersion != dataplaneSchemaVersionV1 || ms.ToVersion != dataplaneSchemaVersionCurrent {
		t.Fatalf("v1 migration versions = %+v", ms)
	}
	if !ms.Applied {
		t.Fatalf("v1 DB should be migrated: %+v", ms)
	}
}

func TestBoltSnapshotPersistenceMigrationFailsForCorruptMeta(t *testing.T) {
	path := t.TempDir() + "/cache.bbolt"
	db, err := bolt.Open(path, 0o600, &bolt.Options{Timeout: time.Second})
	if err != nil {
		t.Fatalf("open corrupt seed db: %v", err)
	}
	if err := db.Update(func(tx *bolt.Tx) error {
		mb, err := tx.CreateBucketIfNotExists(dataplaneMetaBucket)
		if err != nil {
			return err
		}
		return mb.Put(dataplaneSchemaKey, []byte("{invalid-json"))
	}); err != nil {
		_ = db.Close()
		t.Fatalf("seed corrupt meta: %v", err)
	}
	_ = db.Close()

	if _, err := openBoltSnapshotPersistence(path); err == nil {
		t.Fatalf("expected open failure for corrupt migration metadata")
	}
}

func TestBoltSnapshotPersistenceSearchPrioritizesKindsAndOffsets(t *testing.T) {
	store, err := openBoltSnapshotPersistence(t.TempDir() + "/cache.bbolt")
	if err != nil {
		t.Fatalf("open persistence: %v", err)
	}
	defer func() { _ = store.Close() }()

	meta := SnapshotMetadata{ObservedAt: time.Now().UTC()}
	mustSave := func(kind ResourceKind, snap any) {
		t.Helper()
		if err := store.Save("ctx", kind, "app", snap); err != nil {
			t.Fatalf("save %s: %v", kind, err)
		}
	}
	mustSave(ResourceKindPods, PodsSnapshot{Items: []dto.PodListItemDTO{{Name: "search-target-pod", Namespace: "app"}}, Meta: meta})
	mustSave(ResourceKindStatefulSets, StatefulSetsSnapshot{Items: []dto.StatefulSetDTO{{Name: "search-target-sts", Namespace: "app"}}, Meta: meta})
	mustSave(ResourceKindDeployments, DeploymentsSnapshot{Items: []dto.DeploymentListItemDTO{{Name: "search-target-dep", Namespace: "app"}}, Meta: meta})
	mustSave(ResourceKindHelmReleases, HelmReleasesSnapshot{Items: []dto.HelmReleaseDTO{{Name: "search-target-helm", Namespace: "app"}}, Meta: meta})

	firstPage, err := store.SearchName("ctx", "search-target", 2, 0)
	if err != nil {
		t.Fatalf("first page search: %v", err)
	}
	if got := []string{firstPage[0].Kind, firstPage[1].Kind}; got[0] != string(ResourceKindHelmReleases) || got[1] != string(ResourceKindDeployments) {
		t.Fatalf("first page kind order = %+v", got)
	}
	secondPage, err := store.SearchName("ctx", "search-target", 2, 2)
	if err != nil {
		t.Fatalf("second page search: %v", err)
	}
	if got := []string{secondPage[0].Kind, secondPage[1].Kind}; got[0] != string(ResourceKindStatefulSets) || got[1] != string(ResourceKindPods) {
		t.Fatalf("second page kind order = %+v", got)
	}
}

func TestBoltSnapshotPersistencePrunesOlderSnapshotsAndSearchIndex(t *testing.T) {
	store, err := openBoltSnapshotPersistence(t.TempDir() + "/cache.bbolt")
	if err != nil {
		t.Fatalf("open persistence: %v", err)
	}
	defer func() { _ = store.Close() }()

	oldMeta := SnapshotMetadata{ObservedAt: time.Now().UTC().Add(-48 * time.Hour)}
	freshMeta := SnapshotMetadata{ObservedAt: time.Now().UTC().Add(-time.Hour)}
	if err := store.Save("ctx", ResourceKindPods, "old", PodsSnapshot{
		Items: []dto.PodListItemDTO{{Name: "old-pod", Namespace: "old"}},
		Meta:  oldMeta,
	}); err != nil {
		t.Fatalf("save old snapshot: %v", err)
	}
	if err := store.Save("ctx", ResourceKindPods, "fresh", PodsSnapshot{
		Items: []dto.PodListItemDTO{{Name: "fresh-pod", Namespace: "fresh"}},
		Meta:  freshMeta,
	}); err != nil {
		t.Fatalf("save fresh snapshot: %v", err)
	}

	if err := store.PruneOlderThan("ctx", 24*time.Hour); err != nil {
		t.Fatalf("prune old snapshots: %v", err)
	}

	var old PodsSnapshot
	ok, err := store.Load("ctx", ResourceKindPods, "old", &old)
	if err != nil {
		t.Fatalf("load old snapshot: %v", err)
	}
	if ok {
		t.Fatalf("old snapshot was not pruned")
	}
	var fresh PodsSnapshot
	ok, err = store.Load("ctx", ResourceKindPods, "fresh", &fresh)
	if err != nil {
		t.Fatalf("load fresh snapshot: %v", err)
	}
	if !ok || len(fresh.Items) != 1 || fresh.Items[0].Name != "fresh-pod" {
		t.Fatalf("fresh snapshot after prune ok=%v snap=%+v", ok, fresh)
	}

	rows, err := store.SearchName("ctx", "pod", 10, 0)
	if err != nil {
		t.Fatalf("search after prune: %v", err)
	}
	if len(rows) != 1 || rows[0].Name != "fresh-pod" {
		t.Fatalf("search rows after prune = %+v", rows)
	}
}

func TestBoltSnapshotPersistenceSignalHistoryRoundTripAndPrune(t *testing.T) {
	store, err := openBoltSnapshotPersistence(t.TempDir() + "/cache.bbolt")
	if err != nil {
		t.Fatalf("open persistence: %v", err)
	}
	defer func() { _ = store.Close() }()

	now := time.Now().UTC().Unix()
	if err := store.UpsertSignalHistory("ctx", map[string]SignalHistoryRecord{
		"pod_restarts|namespace|team-a|Pod|api-0": {
			FirstSeenAt:  now - 7200,
			LastSeenAt:   now - 60,
			SeenCount:    3,
			ObservedDays: []int64{signalObservedDay(now - 7200), signalObservedDay(now - 60)},
		},
		"empty_secret|namespace|team-a|Secret|token": {
			FirstSeenAt: now - int64((48 * time.Hour).Seconds()),
			LastSeenAt:  now - int64((48 * time.Hour).Seconds()),
			SeenCount:   1,
		},
	}); err != nil {
		t.Fatalf("upsert signal history: %v", err)
	}

	history, err := store.LoadSignalHistory("ctx")
	if err != nil {
		t.Fatalf("load signal history: %v", err)
	}
	if len(history) != 2 {
		t.Fatalf("history len = %d, want 2", len(history))
	}
	if got := history["pod_restarts|namespace|team-a|Pod|api-0"]; got.FirstSeenAt != now-7200 || got.LastSeenAt != now-60 || got.SeenCount != 3 || len(got.ObservedDays) == 0 {
		t.Fatalf("pod signal history = %+v", got)
	}

	if err := store.PruneSignalHistoryOlderThan("ctx", 24*time.Hour); err != nil {
		t.Fatalf("prune signal history: %v", err)
	}
	history, err = store.LoadSignalHistory("ctx")
	if err != nil {
		t.Fatalf("reload signal history: %v", err)
	}
	if len(history) != 1 {
		t.Fatalf("history len after prune = %d, want 1", len(history))
	}
	if _, ok := history["empty_secret|namespace|team-a|Secret|token"]; ok {
		t.Fatalf("stale signal history was not pruned: %+v", history)
	}
	if err := store.DeleteSignalHistory("ctx", "pod_restarts|namespace|team-a|Pod|api-0"); err != nil {
		t.Fatalf("delete signal history: %v", err)
	}
	history, err = store.LoadSignalHistory("ctx")
	if err != nil || len(history) != 0 {
		t.Fatalf("history after delete = %+v, err %v", history, err)
	}
}

func TestBoltSnapshotPersistenceSignalAcknowledgementRoundTripAndPrune(t *testing.T) {
	store, err := openBoltSnapshotPersistence(t.TempDir() + "/cache.bbolt")
	if err != nil {
		t.Fatalf("open persistence: %v", err)
	}
	defer func() { _ = store.Close() }()

	now := time.Now().UTC().Unix()
	freshKey := "pod_restarts|namespace|team-a|Pod|api-0"
	staleKey := "empty_secret|namespace|team-a|Secret|token"
	if err := store.UpsertSignalAcknowledgement("ctx", freshKey, SignalAcknowledgementRecord{
		AcknowledgedAt: now - 60,
		Comment:        "rollout in progress",
		UpdatedAt:      now - 60,
	}); err != nil {
		t.Fatalf("upsert fresh acknowledgement: %v", err)
	}
	if err := store.UpsertSignalAcknowledgement("ctx", staleKey, SignalAcknowledgementRecord{
		AcknowledgedAt: now - int64((48 * time.Hour).Seconds()),
		Comment:        "old",
		UpdatedAt:      now - int64((48 * time.Hour).Seconds()),
	}); err != nil {
		t.Fatalf("upsert stale acknowledgement: %v", err)
	}

	acks, err := store.LoadSignalAcknowledgements("ctx")
	if err != nil {
		t.Fatalf("load acknowledgements: %v", err)
	}
	if len(acks) != 2 {
		t.Fatalf("acks len = %d, want 2", len(acks))
	}
	if got := acks[freshKey]; got.Comment != "rollout in progress" {
		t.Fatalf("fresh acknowledgement = %+v", got)
	}

	if err := store.DeleteSignalAcknowledgement("ctx", freshKey); err != nil {
		t.Fatalf("delete acknowledgement: %v", err)
	}
	acks, err = store.LoadSignalAcknowledgements("ctx")
	if err != nil {
		t.Fatalf("reload acknowledgements: %v", err)
	}
	if _, ok := acks[freshKey]; ok {
		t.Fatalf("fresh acknowledgement was not deleted: %+v", acks)
	}

	if err := store.PruneSignalAcknowledgementsOlderThan("ctx", 24*time.Hour); err != nil {
		t.Fatalf("prune acknowledgements: %v", err)
	}
	acks, err = store.LoadSignalAcknowledgements("ctx")
	if err != nil {
		t.Fatalf("reload acknowledgements after prune: %v", err)
	}
	if len(acks) != 0 {
		t.Fatalf("acks len after prune = %d, want 0: %+v", len(acks), acks)
	}
}

func TestExecuteNamespacedSnapshotRelationshipPersistedFallbackOnLiveFailure(t *testing.T) {
	store, err := openBoltSnapshotPersistence(t.TempDir() + "/cache.bbolt")
	if err != nil {
		t.Fatalf("open persistence: %v", err)
	}
	defer func() { _ = store.Close() }()

	observed := time.Now().UTC().Add(-time.Hour)
	wantRelationships := []dto.ResourceRelationshipRecord{testSnapshotRelationshipItem("stale-pod").ResourceRelationshipMetadata()}
	wantRelationships[0].Resource.Namespace = "app"
	wantRelationships[0].References[0].Target.Namespace = "app"
	wantMetadata := &dto.ResourceRelationshipSnapshotMetadata{
		Version: dto.ResourceRelationshipSnapshotMetadataVersion,
		FamilyCoverage: map[dto.ResourceRelationshipFamily]dto.ResourceRelationshipCoverageDTO{
			dto.ResourceRelationshipFamilyOwner: {Coverage: dto.ResourceRelationshipCoverageFull, Completeness: dto.ResourceRelationshipCompletenessComplete},
		},
		SourceItems: 1, EvidenceRecords: 1,
	}
	persisted := PodsSnapshot{
		Items:                []dto.PodListItemDTO{{Name: "stale-pod", Namespace: "app"}},
		Relationships:        wantRelationships,
		RelationshipMetadata: wantMetadata,
		Meta: SnapshotMetadata{
			ObservedAt:   observed,
			Freshness:    FreshnessClassHot,
			Coverage:     CoverageClassFull,
			Degradation:  DegradationClassNone,
			Completeness: CompletenessClassComplete,
		},
	}
	if err := store.Save("ctx", ResourceKindPods, "app", persisted); err != nil {
		t.Fatalf("save persisted snapshot: %v", err)
	}

	policy := DefaultDataplanePolicy()
	policy.Persistence.Enabled = true
	plane := newClusterPlane("ctx", ProfileFocused, DiscoveryModeTargeted, ObservationScope{}, func() DataplanePolicy {
		return policy
	}, func() snapshotPersistence {
		return store
	}, nil)

	// Critical startup reads return restored data before the background refresh.
	snap, err := plane.PodsSnapshot(context.Background(), newWorkScheduler(1), persistenceFailingClientsProvider{}, "app", WorkPriorityMedium)
	if err == nil {
		t.Fatalf("expected live refresh error")
	}
	if len(snap.Items) != 1 || snap.Items[0].Name != "stale-pod" {
		t.Fatalf("fallback items = %+v", snap.Items)
	}
	if !reflect.DeepEqual(snap.Relationships, wantRelationships) {
		t.Fatalf("persisted fallback relationships = %+v, want %+v", snap.Relationships, wantRelationships)
	}
	if !reflect.DeepEqual(snap.RelationshipMetadata, wantMetadata) {
		t.Fatalf("persisted fallback metadata = %+v, want %+v", snap.RelationshipMetadata, wantMetadata)
	}
	if got := snap.Relationships[0].References[0]; got.Type != dto.ResourceRelationshipTypeSelector || got.Target.Name != "api" || got.Target.Namespace != "app" || got.Evidence.Selector["app"] != "api" {
		t.Fatalf("persisted fallback relationship contents changed: %+v", got)
	}
	if snap.Meta.Freshness != FreshnessClassStale {
		t.Fatalf("fallback freshness = %q", snap.Meta.Freshness)
	}
	if snap.Err == nil || snap.Err.Class != NormalizedErrorClassUnknown {
		t.Fatalf("fallback normalized error = %+v", snap.Err)
	}
}

func TestManagerHydratesPersistedSnapshotsOnDemand(t *testing.T) {
	t.Setenv("XDG_CACHE_HOME", t.TempDir())

	store, err := openBoltSnapshotPersistence("")
	if err != nil {
		t.Fatalf("open persistence: %v", err)
	}
	observed := time.Now().UTC().Add(-time.Hour)
	meta := SnapshotMetadata{
		ObservedAt:   observed,
		Freshness:    FreshnessClassHot,
		Coverage:     CoverageClassFull,
		Degradation:  DegradationClassNone,
		Completeness: CompletenessClassComplete,
	}
	if err := store.Save("ctx", ResourceKindNamespaces, "", NamespaceSnapshot{
		Items: []dto.NamespaceListItemDTO{{Name: "app"}},
		Meta:  meta,
	}); err != nil {
		t.Fatalf("save namespace snapshot: %v", err)
	}
	if err := store.Save("ctx", ResourceKindPods, "app", PodsSnapshot{
		Items: []dto.PodListItemDTO{{Name: "api-7f", Namespace: "app"}},
		Meta:  meta,
	}); err != nil {
		t.Fatalf("save pod snapshot: %v", err)
	}
	if err := store.Close(); err != nil {
		t.Fatalf("close seed persistence: %v", err)
	}

	policy := DefaultDataplanePolicy()
	policy.Persistence.Enabled = true
	policy.Persistence.MaxAgeHours = 24
	m := NewManager(ManagerConfig{Policy: policy}).(*manager)
	defer func() {
		if sp := m.currentPersistence(); sp != nil {
			_ = sp.Close()
		}
	}()

	planeAny, err := m.PlaneForCluster(context.Background(), "ctx")
	if err != nil {
		t.Fatalf("plane for cluster: %v", err)
	}
	plane := planeAny.(*clusterPlane)
	defer m.ClosePodsLive()
	if err := plane.restoreSnapshotCell(context.Background(), ResourceKindNamespaces, "", true); err != nil {
		t.Fatal(err)
	}
	if err := plane.restoreSnapshotCell(context.Background(), ResourceKindPods, "app", true); err != nil {
		t.Fatal(err)
	}

	nsSnap, ok := peekClusterSnapshot(&plane.nsStore)
	if !ok || len(nsSnap.Items) != 1 || nsSnap.Items[0].Name != "app" {
		t.Fatalf("hydrated namespaces ok=%v snap=%+v", ok, nsSnap)
	}
	if nsSnap.Meta.Freshness != FreshnessClassStale {
		t.Fatalf("hydrated namespace freshness = %q", nsSnap.Meta.Freshness)
	}

	podSnap, ok := peekNamespacedSnapshot(&plane.podsStore, "app")
	if !ok || len(podSnap.Items) != 1 || podSnap.Items[0].Name != "api-7f" {
		t.Fatalf("hydrated pods ok=%v snap=%+v", ok, podSnap)
	}
	if podSnap.Meta.Freshness != FreshnessClassStale {
		t.Fatalf("hydrated pod freshness = %q", podSnap.Meta.Freshness)
	}
}

func TestHydratePersistedSnapshotsContinuesAfterBadCell(t *testing.T) {
	store, err := openBoltSnapshotPersistence(t.TempDir() + "/cache.bbolt")
	if err != nil {
		t.Fatalf("open persistence: %v", err)
	}
	defer func() { _ = store.Close() }()

	observed := time.Now().UTC().Add(-time.Hour)
	meta := SnapshotMetadata{
		ObservedAt:   observed,
		Freshness:    FreshnessClassHot,
		Coverage:     CoverageClassFull,
		Degradation:  DegradationClassNone,
		Completeness: CompletenessClassComplete,
	}
	if err := store.Save("ctx", ResourceKindPods, "app", PodsSnapshot{
		Items: []dto.PodListItemDTO{{Name: "api-7f", Namespace: "app"}},
		Meta:  meta,
	}); err != nil {
		t.Fatalf("save pod snapshot: %v", err)
	}
	if err := store.db.Update(func(tx *bolt.Tx) error {
		b, err := tx.CreateBucketIfNotExists(dataplaneSnapshotBucket)
		if err != nil {
			return err
		}
		return b.Put(snapshotKey("ctx", ResourceKindCustomResources, "bad"), []byte("{"))
	}); err != nil {
		t.Fatalf("seed bad snapshot cell: %v", err)
	}

	policy := DefaultDataplanePolicy()
	policy.Persistence.Enabled = true
	plane := newClusterPlane("ctx", ProfileFocused, DiscoveryModeTargeted, ObservationScope{}, func() DataplanePolicy {
		return policy
	}, func() snapshotPersistence {
		return store
	}, nil)

	if err := plane.hydratePersistedSnapshots(policy.PersistenceMaxAge()); err == nil {
		t.Fatalf("expected bad cell hydration error")
	}
	podSnap, ok := peekNamespacedSnapshot(&plane.podsStore, "app")
	if !ok || len(podSnap.Items) != 1 || podSnap.Items[0].Name != "api-7f" {
		t.Fatalf("hydrated pods after bad cell ok=%v snap=%+v", ok, podSnap)
	}
}

func TestManagerPersistenceEnabledByDefaultOpensCache(t *testing.T) {
	t.Setenv("XDG_CACHE_HOME", t.TempDir())

	m := NewManager(ManagerConfig{}).(*manager)
	if sp := m.currentPersistence(); sp == nil {
		t.Fatalf("default manager did not open persistence")
	} else {
		t.Cleanup(func() { _ = sp.Close() })
	}

	planeAny, err := m.PlaneForCluster(context.Background(), "ctx")
	if err != nil {
		t.Fatalf("plane for cluster: %v", err)
	}
	plane := planeAny.(*clusterPlane)
	if sp := plane.currentPersistence(); sp == nil {
		t.Fatalf("default plane has no persistence")
	}

	got, err := m.SearchCachedResources(context.Background(), "ctx", "api", 10, 0)
	if err != nil {
		t.Fatalf("search with default persistence: %v", err)
	}
	if got.HasMore || len(got.Items) != 0 {
		t.Fatalf("empty default cache search = %+v", got)
	}
}

func TestManagerDisablesPersistenceWhenMigrationFails(t *testing.T) {
	t.Setenv("XDG_CACHE_HOME", t.TempDir())
	cachePath := defaultDataplanePersistencePath()
	if err := os.MkdirAll(filepath.Dir(cachePath), 0o700); err != nil {
		t.Fatalf("mkdir cache dir: %v", err)
	}
	db, err := bolt.Open(cachePath, 0o600, &bolt.Options{Timeout: time.Second})
	if err != nil {
		t.Fatalf("open corrupt db: %v", err)
	}
	if err := db.Update(func(tx *bolt.Tx) error {
		mb, err := tx.CreateBucketIfNotExists(dataplaneMetaBucket)
		if err != nil {
			return err
		}
		return mb.Put(dataplaneSchemaKey, []byte("{broken"))
	}); err != nil {
		_ = db.Close()
		t.Fatalf("seed corrupt schema: %v", err)
	}
	_ = db.Close()

	m := NewManager(ManagerConfig{}).(*manager)
	if sp := m.currentPersistence(); sp != nil {
		t.Fatalf("persistence should be disabled on migration failure")
	}
	if m.Policy().Persistence.Enabled {
		t.Fatalf("policy should disable persistence after migration failure")
	}
	if _, err := m.PlaneForCluster(context.Background(), "ctx"); err != nil {
		t.Fatalf("plane creation should still work without persistence: %v", err)
	}
}

func TestManagerSearchCachedResourcesUsesInMemorySnapshotsWithoutPersistence(t *testing.T) {
	t.Setenv("XDG_CACHE_HOME", t.TempDir())

	m := NewManager(ManagerConfig{}).(*manager)
	planeAny, err := m.PlaneForCluster(context.Background(), "ctx")
	if err != nil {
		t.Fatalf("plane for cluster: %v", err)
	}
	plane := planeAny.(*clusterPlane)
	now := time.Now().UTC()
	meta := SnapshotMetadata{ObservedAt: now}
	setClusterSnapshot(&plane.nsStore, NamespaceSnapshot{
		Items: []dto.NamespaceListItemDTO{{Name: "app-prod"}},
		Meta:  meta,
	})
	setNamespacedSnapshot(&plane.podsStore, "app-prod", PodsSnapshot{
		Items: []dto.PodListItemDTO{{
			Name:               "api-7f",
			Namespace:          "app-prod",
			ListHealthHint:     "problem",
			ListStatus:         "CrashLoopBackOff",
			ListSignalSeverity: "high",
			ListSignalCount:    2,
		}},
		Meta: meta,
	})

	got, err := m.SearchCachedResources(context.Background(), "ctx", "app-prod", 10, 0)
	if err != nil {
		t.Fatalf("search namespace from memory: %v", err)
	}
	if len(got.Items) != 2 {
		t.Fatalf("namespace search from memory = %+v", got)
	}
	foundNamespace := false
	foundPodByNamespace := false
	for _, item := range got.Items {
		if item.Kind == string(ResourceKindNamespaces) && item.Name == "app-prod" {
			foundNamespace = true
		}
		if item.Kind == string(ResourceKindPods) && item.Namespace == "app-prod" && item.Name == "api-7f" && item.MatchReason == "namespace" {
			foundPodByNamespace = true
		}
	}
	if !foundNamespace || !foundPodByNamespace {
		t.Fatalf("namespace search from memory = %+v", got)
	}

	got, err = m.SearchCachedResources(context.Background(), "ctx", "API", 10, 0)
	if err != nil {
		t.Fatalf("search pod from memory: %v", err)
	}
	if len(got.Items) != 1 || got.Items[0].Kind != string(ResourceKindPods) || got.Items[0].Namespace != "app-prod" || got.Items[0].Name != "api-7f" {
		t.Fatalf("pod search from memory = %+v", got)
	}
	if got.Items[0].HealthBucket != "problem" || got.Items[0].SignalSeverity != "high" || got.Items[0].SignalCount != 2 || !got.Items[0].NeedsAttention {
		t.Fatalf("pod search enrichment = %+v", got.Items[0])
	}

	got, err = m.SearchCachedResources(context.Background(), "ctx", "app-prod high", 10, 0)
	if err != nil {
		t.Fatalf("search pod by namespace/signal from memory: %v", err)
	}
	if len(got.Items) != 1 || got.Items[0].Name != "api-7f" || got.Items[0].MatchReason != "namespace" {
		t.Fatalf("pod search by enriched fields = %+v", got)
	}
}

func TestBoltSnapshotPersistenceSignalSuppressionRoundTripIsolationOverwriteDeleteAndPrune(t *testing.T) {
	path := filepath.Join(t.TempDir(), "cache.bbolt")
	store, err := openBoltSnapshotPersistence(path)
	if err != nil {
		t.Fatalf("open persistence: %v", err)
	}
	now := time.Unix(2_000_000_000, 0).UTC()
	sharedKey := "pod_restarts|namespace|team-a|Pod|api-0"
	ctxA := signalSuppressionTestRecord(now, SignalSuppressionModeUntilChanged, "a")
	ctxB := signalSuppressionTestRecord(now, SignalSuppressionModeUntilChanged, "b")
	if err := store.UpsertSignalSuppression("ctx-a", sharedKey, ctxA); err != nil {
		t.Fatalf("upsert ctx-a: %v", err)
	}
	if err := store.UpsertSignalSuppression("ctx-b", sharedKey, ctxB); err != nil {
		t.Fatalf("upsert ctx-b: %v", err)
	}
	if err := store.Close(); err != nil {
		t.Fatalf("close persistence: %v", err)
	}
	store, err = openBoltSnapshotPersistence(path)
	if err != nil {
		t.Fatalf("reopen persistence: %v", err)
	}
	defer func() { _ = store.Close() }()
	loadedA, err := store.LoadSignalSuppressions("ctx-a")
	if err != nil {
		t.Fatalf("load ctx-a: %v", err)
	}
	loadedB, err := store.LoadSignalSuppressions("ctx-b")
	if err != nil {
		t.Fatalf("load ctx-b: %v", err)
	}
	if !reflect.DeepEqual(loadedA, map[string]SignalSuppressionRecord{sharedKey: ctxA}) || !reflect.DeepEqual(loadedB, map[string]SignalSuppressionRecord{sharedKey: ctxB}) {
		t.Fatalf("round trip/isolation: ctx-a=%+v ctx-b=%+v", loadedA, loadedB)
	}
	replacement := signalSuppressionTestRecord(now, SignalSuppressionModeSnooze, "replacement")
	if err := store.UpsertSignalSuppression("ctx-a", sharedKey, replacement); err != nil {
		t.Fatalf("overwrite ctx-a: %v", err)
	}
	loadedA, err = store.LoadSignalSuppressions("ctx-a")
	if err != nil || !reflect.DeepEqual(loadedA[sharedKey], replacement) {
		t.Fatalf("load overwritten ctx-a = %+v, %v", loadedA, err)
	}
	if err := store.DeleteSignalSuppression("ctx-a", sharedKey); err != nil {
		t.Fatalf("delete ctx-a: %v", err)
	}
	loadedA, err = store.LoadSignalSuppressions("ctx-a")
	if err != nil || len(loadedA) != 0 {
		t.Fatalf("ctx-a after delete = %+v, %v", loadedA, err)
	}
	loadedB, err = store.LoadSignalSuppressions("ctx-b")
	if err != nil || !reflect.DeepEqual(loadedB[sharedKey], ctxB) {
		t.Fatalf("ctx-b changed by ctx-a overwrite/delete = %+v, %v", loadedB, err)
	}

	fresh := signalSuppressionTestRecord(now, SignalSuppressionModeUntilChanged, "c")
	expired := SignalSuppressionRecord{Mode: SignalSuppressionModeSnooze, CreatedAt: now.Add(-2 * time.Hour).Unix(), UpdatedAt: now.Add(-2 * time.Hour).Unix(), ExpiresAt: now.Add(-time.Hour).Unix(), FingerprintVersion: SignalFingerprintVersion}
	stale := signalSuppressionTestRecord(now, SignalSuppressionModeUntilChanged, "d")
	stale.CreatedAt, stale.UpdatedAt = now.Add(-49*time.Hour).Unix(), now.Add(-49*time.Hour).Unix()
	for key, rec := range map[string]SignalSuppressionRecord{"fresh": fresh, "expired": expired, "stale": stale} {
		if err := store.UpsertSignalSuppression("ctx-a", key, rec); err != nil {
			t.Fatalf("upsert %s: %v", key, err)
		}
	}
	malformedJSONKey, err := encodeSignalSuppressionKey("ctx-a", "malformed-json")
	if err != nil {
		t.Fatalf("encode malformed-json key: %v", err)
	}
	malformedRecordKey, err := encodeSignalSuppressionKey("ctx-a", "malformed-record")
	if err != nil {
		t.Fatalf("encode malformed-record key: %v", err)
	}
	if err := store.db.Update(func(tx *bolt.Tx) error {
		bucket, err := tx.CreateBucketIfNotExists(dataplaneSignalSuppressionBucket)
		if err != nil {
			return err
		}
		if err := bucket.Put(malformedJSONKey, []byte("{")); err != nil {
			return err
		}
		payload, err := json.Marshal(SignalSuppressionRecord{Mode: "forever", CreatedAt: now.Unix(), UpdatedAt: now.Unix(), FingerprintVersion: SignalFingerprintVersion})
		if err != nil {
			return err
		}
		return bucket.Put(malformedRecordKey, payload)
	}); err != nil {
		t.Fatalf("seed malformed suppressions: %v", err)
	}
	if err := store.PruneSignalSuppressions("ctx-a", now, 48*time.Hour); err != nil {
		t.Fatalf("prune ctx-a: %v", err)
	}
	loadedA, err = store.LoadSignalSuppressions("ctx-a")
	if err != nil {
		t.Fatalf("load ctx-a after prune: %v", err)
	}
	if !reflect.DeepEqual(loadedA, map[string]SignalSuppressionRecord{"fresh": fresh}) {
		t.Fatalf("ctx-a after prune = %+v", loadedA)
	}
	loadedB, err = store.LoadSignalSuppressions("ctx-b")
	if err != nil || !reflect.DeepEqual(loadedB, map[string]SignalSuppressionRecord{sharedKey: ctxB}) {
		t.Fatalf("ctx-b changed by scoped prune = %+v, %v", loadedB, err)
	}
}

func TestBoltSnapshotPersistenceSignalSuppressionKeysAreCollisionSafe(t *testing.T) {
	store, err := openBoltSnapshotPersistence(filepath.Join(t.TempDir(), "cache.bbolt"))
	if err != nil {
		t.Fatalf("open persistence: %v", err)
	}
	defer func() { _ = store.Close() }()

	now := time.Unix(2_000_000_000, 0).UTC()
	tests := []struct {
		context string
		key     string
		marker  string
	}{
		{context: "a\x00b", key: "c", marker: "a"},
		{context: "a", key: "b\x00c", marker: "b"},
		{context: "ab", key: "b\x00c", marker: "c"},
		{context: "ctx|分隔\x00tail", key: "signal|键\x00tail", marker: "d"},
	}
	want := map[string]map[string]SignalSuppressionRecord{}
	for _, tt := range tests {
		rec := signalSuppressionTestRecord(now, SignalSuppressionModeUntilChanged, tt.marker)
		if err := store.UpsertSignalSuppression(tt.context, tt.key, rec); err != nil {
			t.Fatalf("upsert context %q key %q: %v", tt.context, tt.key, err)
		}
		if want[tt.context] == nil {
			want[tt.context] = map[string]SignalSuppressionRecord{}
		}
		want[tt.context][tt.key] = rec
	}
	for contextName, expected := range want {
		got, err := store.LoadSignalSuppressions(contextName)
		if err != nil {
			t.Fatalf("load context %q: %v", contextName, err)
		}
		if !reflect.DeepEqual(got, expected) {
			t.Fatalf("load context %q = %+v, want %+v", contextName, got, expected)
		}
	}

	for _, tt := range tests {
		encoded, err := encodeSignalSuppressionKey(tt.context, tt.key)
		if err != nil {
			t.Fatalf("encode context %q key %q: %v", tt.context, tt.key, err)
		}
		contextName, key, err := decodeSignalSuppressionKey(encoded)
		if err != nil || contextName != tt.context || key != tt.key {
			t.Fatalf("decode = (%q, %q, %v), want (%q, %q, nil)", contextName, key, err, tt.context, tt.key)
		}
	}
	if _, err := signalSuppressionContextPrefix(""); err == nil {
		t.Fatal("empty context prefix unexpectedly succeeded")
	}
	if _, err := encodeSignalSuppressionKey("ctx", ""); err == nil {
		t.Fatal("empty suppression key unexpectedly encoded")
	}
	if _, _, err := decodeSignalSuppressionKey([]byte{signalSuppressionKeyEncodingVersion, 0, 0, 0, 1, 'a'}); err == nil {
		t.Fatal("encoded key without record key unexpectedly decoded")
	}
}

func TestBoltSnapshotPersistenceReplaceSignalSuppressionsIsAtomicAndContextScoped(t *testing.T) {
	store, err := openBoltSnapshotPersistence(filepath.Join(t.TempDir(), "cache.bbolt"))
	if err != nil {
		t.Fatalf("open persistence: %v", err)
	}
	defer func() { _ = store.Close() }()

	now := time.Unix(2_000_000_000, 0).UTC()
	oldOne := signalSuppressionTestRecord(now, SignalSuppressionModeUntilChanged, "a")
	oldTwo := signalSuppressionTestRecord(now, SignalSuppressionModeUntilChanged, "b")
	other := signalSuppressionTestRecord(now, SignalSuppressionModeUntilChanged, "c")
	for key, rec := range map[string]SignalSuppressionRecord{"old-one": oldOne, "old-two": oldTwo} {
		if err := store.UpsertSignalSuppression("a", key, rec); err != nil {
			t.Fatalf("seed a/%s: %v", key, err)
		}
	}
	if err := store.UpsertSignalSuppression("ab", "other", other); err != nil {
		t.Fatalf("seed ab: %v", err)
	}

	newOne := signalSuppressionTestRecord(now, SignalSuppressionModeSnooze, "d")
	newTwo := signalSuppressionTestRecord(now, SignalSuppressionModeUntilChanged, "e")
	replacement := map[string]SignalSuppressionRecord{"new\x00one": newOne, "new-two": newTwo}
	if err := store.ReplaceSignalSuppressions("a", replacement); err != nil {
		t.Fatalf("replace a: %v", err)
	}
	gotA, err := store.LoadSignalSuppressions("a")
	if err != nil || !reflect.DeepEqual(gotA, replacement) {
		t.Fatalf("a after replace = %+v, %v; want %+v", gotA, err, replacement)
	}
	gotAB, err := store.LoadSignalSuppressions("ab")
	if err != nil || !reflect.DeepEqual(gotAB, map[string]SignalSuppressionRecord{"other": other}) {
		t.Fatalf("ab changed by a replacement = %+v, %v", gotAB, err)
	}

	if err := store.ReplaceSignalSuppressions("a", nil); err != nil {
		t.Fatalf("clear a: %v", err)
	}
	gotA, err = store.LoadSignalSuppressions("a")
	if err != nil || len(gotA) != 0 {
		t.Fatalf("a after clear = %+v, %v", gotA, err)
	}

	if err := store.UpsertSignalSuppression("a", "preserved", oldOne); err != nil {
		t.Fatalf("seed rollback record: %v", err)
	}
	if err := store.ReplaceSignalSuppressions("a", map[string]SignalSuppressionRecord{"": newOne}); err == nil {
		t.Fatal("replace with empty key unexpectedly succeeded")
	}
	gotA, err = store.LoadSignalSuppressions("a")
	if err != nil || !reflect.DeepEqual(gotA, map[string]SignalSuppressionRecord{"preserved": oldOne}) {
		t.Fatalf("a after invalid replacement = %+v, %v; old records were not rolled back", gotA, err)
	}
	oversizedKey := strings.Repeat("x", 40*1024)
	if err := store.ReplaceSignalSuppressions("a", map[string]SignalSuppressionRecord{oversizedKey: newOne}); err == nil {
		t.Fatal("replace with oversized bbolt key unexpectedly succeeded")
	}
	gotA, err = store.LoadSignalSuppressions("a")
	if err != nil || !reflect.DeepEqual(gotA, map[string]SignalSuppressionRecord{"preserved": oldOne}) {
		t.Fatalf("a after failed replacement = %+v, %v; old records were not rolled back", gotA, err)
	}
	gotAB, err = store.LoadSignalSuppressions("ab")
	if err != nil || !reflect.DeepEqual(gotAB, map[string]SignalSuppressionRecord{"other": other}) {
		t.Fatalf("ab changed by failed a replacement = %+v, %v", gotAB, err)
	}
}
