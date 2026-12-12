package dataplane

import (
	"bytes"
	"container/heap"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"time"

	bolt "go.etcd.io/bbolt"
)

const searchKeySeparator = "\x00"

const signalSuppressionKeyEncodingVersion byte = 1

var (
	dataplaneSnapshotBucket          = []byte("snapshots_v1")
	dataplaneSearchBucket            = []byte("search_name_v1")
	dataplaneCellIndexBucket         = []byte("search_cell_v1")
	dataplaneSignalBucket            = []byte("signals_v1")
	dataplaneSignalAckBucket         = []byte("signal_ack_v1")
	dataplaneSignalSuppressionBucket = []byte("signal_suppressions_v1")
	dataplaneMetaBucket              = []byte("meta")
	dataplaneSchemaKey               = []byte("schemaVersion")
)

const (
	dataplaneSchemaVersionV1      = 1
	dataplaneSchemaVersionCurrent = 2
)

type persistenceMigrationStatus struct {
	FromVersion int
	ToVersion   int
	Applied     bool
}

type snapshotPersistence interface {
	MigrationStatus() persistenceMigrationStatus
	Load(cluster string, kind ResourceKind, namespace string, into any) (bool, error)
	Save(cluster string, kind ResourceKind, namespace string, snap any) error
	Delete(cluster string, kind ResourceKind, namespace string) error
	PruneOlderThan(cluster string, maxAge time.Duration) error
	ListSnapshots(cluster string) ([]persistedSnapshotCell, error)
	SearchName(cluster string, query string, limit int, offset int, scopes ...SearchScope) ([]dataplaneSearchRow, error)
	LoadSignalHistory(cluster string) (map[string]SignalHistoryRecord, error)
	ReplaceSignalHistory(cluster string, records map[string]SignalHistoryRecord) error
	UpsertSignalHistory(cluster string, updates map[string]SignalHistoryRecord) error
	DeleteSignalHistory(cluster, key string) error
	PruneSignalHistoryOlderThan(cluster string, maxAge time.Duration) error
	LoadSignalAcknowledgements(cluster string) (map[string]SignalAcknowledgementRecord, error)
	ReplaceSignalAcknowledgements(cluster string, records map[string]SignalAcknowledgementRecord) error
	UpsertSignalAcknowledgement(cluster, key string, rec SignalAcknowledgementRecord) error
	DeleteSignalAcknowledgement(cluster, key string) error
	PruneSignalAcknowledgementsOlderThan(cluster string, maxAge time.Duration) error
	LoadSignalSuppressions(cluster string) (map[string]SignalSuppressionRecord, error)
	UpsertSignalSuppression(cluster, key string, rec SignalSuppressionRecord) error
	DeleteSignalSuppression(cluster, key string) error
	ReplaceSignalSuppressions(cluster string, records map[string]SignalSuppressionRecord) error
	PruneSignalSuppressions(cluster string, now time.Time, maxAge time.Duration) error
	Close() error
}

type boltSnapshotPersistence struct {
	db              *bolt.DB
	migrationStatus persistenceMigrationStatus
}

func defaultDataplanePersistencePath() string {
	base, err := os.UserCacheDir()
	if err != nil || base == "" {
		base = os.TempDir()
	}
	return filepath.Join(base, "kview", "dataplane-cache.bbolt")
}

func openBoltSnapshotPersistence(path string) (*boltSnapshotPersistence, error) {
	if path == "" {
		path = defaultDataplanePersistencePath()
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	db, err := bolt.Open(path, 0o600, &bolt.Options{Timeout: time.Second})
	if err != nil {
		return nil, err
	}
	migrationStatus, err := migrateBoltPersistenceIfNeeded(db)
	if err != nil {
		_ = db.Close()
		return nil, err
	}
	if err := db.Update(func(tx *bolt.Tx) error {
		return ensureDataplaneBuckets(tx)
	}); err != nil {
		_ = db.Close()
		return nil, err
	}
	return &boltSnapshotPersistence{db: db, migrationStatus: migrationStatus}, nil
}

func (p *boltSnapshotPersistence) MigrationStatus() persistenceMigrationStatus {
	if p == nil {
		return persistenceMigrationStatus{}
	}
	return p.migrationStatus
}

func migrateBoltPersistenceIfNeeded(db *bolt.DB) (persistenceMigrationStatus, error) {
	status := persistenceMigrationStatus{}
	err := db.Update(func(tx *bolt.Tx) error {
		current, err := readDataplaneSchemaVersion(tx)
		if err != nil {
			return err
		}
		status.FromVersion = current
		if current >= dataplaneSchemaVersionCurrent {
			status.ToVersion = current
			return ensureDataplaneBuckets(tx)
		}
		if current <= 0 {
			current = dataplaneSchemaVersionV1
		}
		for current < dataplaneSchemaVersionCurrent {
			next := current + 1
			if err := runDataplaneMigrationStep(tx, current, next); err != nil {
				return err
			}
			current = next
		}
		status.ToVersion = current
		status.Applied = status.ToVersion != status.FromVersion
		return nil
	})
	if err != nil {
		return persistenceMigrationStatus{}, err
	}
	return status, nil
}

func readDataplaneSchemaVersion(tx *bolt.Tx) (int, error) {
	mb := tx.Bucket(dataplaneMetaBucket)
	if mb != nil {
		raw := mb.Get(dataplaneSchemaKey)
		if len(raw) > 0 {
			var version int
			if err := json.Unmarshal(raw, &version); err != nil {
				return 0, fmt.Errorf("decode dataplane schema version: %w", err)
			}
			return version, nil
		}
	}
	if hasAnyDataplaneV1Bucket(tx) {
		return dataplaneSchemaVersionV1, nil
	}
	return 0, nil
}

func hasAnyDataplaneV1Bucket(tx *bolt.Tx) bool {
	for _, bucket := range [][]byte{dataplaneSnapshotBucket, dataplaneSearchBucket, dataplaneCellIndexBucket, dataplaneSignalBucket} {
		if tx.Bucket(bucket) != nil {
			return true
		}
	}
	return false
}

func runDataplaneMigrationStep(tx *bolt.Tx, fromVersion int, toVersion int) error {
	switch {
	case fromVersion == dataplaneSchemaVersionV1 && toVersion == dataplaneSchemaVersionCurrent:
		if err := ensureDataplaneBuckets(tx); err != nil {
			return err
		}
		return writeDataplaneSchemaVersion(tx, toVersion)
	case fromVersion == 0 && toVersion == dataplaneSchemaVersionV1:
		if err := ensureDataplaneBuckets(tx); err != nil {
			return err
		}
		return writeDataplaneSchemaVersion(tx, toVersion)
	default:
		return fmt.Errorf("unsupported dataplane cache migration: %d -> %d", fromVersion, toVersion)
	}
}

func writeDataplaneSchemaVersion(tx *bolt.Tx, version int) error {
	mb, err := tx.CreateBucketIfNotExists(dataplaneMetaBucket)
	if err != nil {
		return err
	}
	payload, err := json.Marshal(version)
	if err != nil {
		return err
	}
	return mb.Put(dataplaneSchemaKey, payload)
}

func ensureDataplaneBuckets(tx *bolt.Tx) error {
	for _, bucket := range [][]byte{dataplaneSnapshotBucket, dataplaneSearchBucket, dataplaneCellIndexBucket, dataplaneSignalBucket, dataplaneSignalAckBucket, dataplaneSignalSuppressionBucket} {
		if _, err := tx.CreateBucketIfNotExists(bucket); err != nil {
			return err
		}
	}
	mb, err := tx.CreateBucketIfNotExists(dataplaneMetaBucket)
	if err != nil {
		return err
	}
	if mb.Get(dataplaneSchemaKey) == nil {
		if err := writeDataplaneSchemaVersion(tx, dataplaneSchemaVersionCurrent); err != nil {
			return err
		}
	}
	return nil
}

func (p *boltSnapshotPersistence) Close() error {
	if p == nil || p.db == nil {
		return nil
	}
	return p.db.Close()
}

func (p *boltSnapshotPersistence) Load(cluster string, kind ResourceKind, namespace string, into any) (bool, error) {
	return p.LoadBounded(cluster, kind, namespace, into, 0)
}

// LoadBounded checks the encoded size in the same transaction that copies it.
// A large atomic cell remains available to explicit demand, not background work.
func (p *boltSnapshotPersistence) LoadBounded(cluster string, kind ResourceKind, namespace string, into any, maxBytes int) (bool, error) {
	if p == nil || p.db == nil {
		return false, nil
	}
	key := snapshotKey(cluster, kind, namespace)
	var payload []byte
	err := p.db.View(func(tx *bolt.Tx) error {
		b := tx.Bucket(dataplaneSnapshotBucket)
		if b == nil {
			return nil
		}
		raw := b.Get(key)
		if raw == nil {
			return nil
		}
		if maxBytes > 0 && len(raw) > maxBytes {
			return errSnapshotHydrationBudget
		}
		payload = append([]byte(nil), raw...)
		return nil
	})
	if err != nil || payload == nil {
		return false, err
	}
	if err := json.Unmarshal(payload, into); err != nil {
		return false, err
	}
	return true, nil
}

func (p *boltSnapshotPersistence) Save(cluster string, kind ResourceKind, namespace string, snap any) error {
	if p == nil || p.db == nil {
		return nil
	}
	payload, err := json.Marshal(snap)
	if err != nil {
		return err
	}
	cellKey := snapshotKey(cluster, kind, namespace)
	rows := searchRowsFromSnapshot(cluster, kind, namespace, snap)
	return p.db.Update(func(tx *bolt.Tx) error {
		snapshots, err := tx.CreateBucketIfNotExists(dataplaneSnapshotBucket)
		if err != nil {
			return err
		}
		search, err := tx.CreateBucketIfNotExists(dataplaneSearchBucket)
		if err != nil {
			return err
		}
		cells, err := tx.CreateBucketIfNotExists(dataplaneCellIndexBucket)
		if err != nil {
			return err
		}
		if err := snapshots.Put(cellKey, payload); err != nil {
			return err
		}
		if err := deleteCellIndex(search, cells, cellKey); err != nil {
			return err
		}
		indexKeys := make([][]byte, 0, len(rows))
		for _, row := range rows {
			key := searchIndexKey(row)
			value, err := json.Marshal(row)
			if err != nil {
				return err
			}
			if err := search.Put(key, value); err != nil {
				return err
			}
			indexKeys = append(indexKeys, key)
		}
		cellPayload, err := json.Marshal(indexKeys)
		if err != nil {
			return err
		}
		return cells.Put(cellKey, cellPayload)
	})
}

func (p *boltSnapshotPersistence) Delete(cluster string, kind ResourceKind, namespace string) error {
	if p == nil || p.db == nil {
		return nil
	}
	cellKey := snapshotKey(cluster, kind, namespace)
	return p.db.Update(func(tx *bolt.Tx) error {
		snapshots := tx.Bucket(dataplaneSnapshotBucket)
		search := tx.Bucket(dataplaneSearchBucket)
		cells := tx.Bucket(dataplaneCellIndexBucket)
		if snapshots != nil {
			if err := snapshots.Delete(cellKey); err != nil {
				return err
			}
		}
		if search != nil && cells != nil {
			return deleteCellIndex(search, cells, cellKey)
		}
		return nil
	})
}

func (p *boltSnapshotPersistence) PruneOlderThan(cluster string, maxAge time.Duration) error {
	if p == nil || p.db == nil || maxAge <= 0 {
		return nil
	}
	cutoff := time.Now().UTC().Add(-maxAge)
	return p.db.Update(func(tx *bolt.Tx) error {
		snapshots := tx.Bucket(dataplaneSnapshotBucket)
		search := tx.Bucket(dataplaneSearchBucket)
		cells := tx.Bucket(dataplaneCellIndexBucket)
		if snapshots == nil {
			return nil
		}
		var deleteKeys [][]byte
		if err := snapshots.ForEach(func(key, value []byte) error {
			keyCluster, _, _, ok := decodeSnapshotKey(key)
			if !ok || (cluster != "" && keyCluster != cluster) {
				return nil
			}
			observed, ok := persistedSnapshotObservedAt(value)
			if !ok || observed.IsZero() || !observed.Before(cutoff) {
				return nil
			}
			deleteKeys = append(deleteKeys, append([]byte(nil), key...))
			return nil
		}); err != nil {
			return err
		}
		for _, key := range deleteKeys {
			if err := snapshots.Delete(key); err != nil {
				return err
			}
			if search != nil && cells != nil {
				if err := deleteCellIndex(search, cells, key); err != nil {
					return err
				}
			}
		}
		return nil
	})
}

type persistedSnapshotCell struct {
	Kind      ResourceKind
	Namespace string
	Payload   []byte
}

// SnapshotKeysPage bounds cursor work as well as result count, including malformed
// keys. Cursor bytes are owned copies and no JSON payload leaves the transaction.
func (p *boltSnapshotPersistence) SnapshotKeysPage(cluster string, after []byte, limit int) ([]persistedSnapshotCell, []byte, error) {
	if p == nil || p.db == nil {
		return nil, nil, nil
	}
	if limit < 1 || limit > 64 {
		limit = 64
	}
	prefix := []byte(keyPart(cluster) + "/")
	var cells []persistedSnapshotCell
	var next []byte
	err := p.db.View(func(tx *bolt.Tx) error {
		b := tx.Bucket(dataplaneSnapshotBucket)
		if b == nil {
			return nil
		}
		c := b.Cursor()
		k, _ := c.Seek(prefix)
		if len(after) > 0 {
			k, _ = c.Seek(after)
			if bytes.Equal(k, after) {
				k, _ = c.Next()
			}
		}
		for n := 0; k != nil && bytes.HasPrefix(k, prefix) && n < limit; n++ {
			next = append(next[:0], k...)
			owner, kind, ns, ok := decodeSnapshotKey(k)
			if ok && owner == cluster {
				cells = append(cells, persistedSnapshotCell{Kind: ResourceKind(kind), Namespace: ns})
			}
			k, _ = c.Next()
		}
		if k == nil || !bytes.HasPrefix(k, prefix) {
			next = nil
		}
		return nil
	})
	return cells, next, err
}

func (p *boltSnapshotPersistence) ListSnapshots(cluster string) ([]persistedSnapshotCell, error) {
	if p == nil || p.db == nil {
		return nil, nil
	}
	var cells []persistedSnapshotCell
	err := p.db.View(func(tx *bolt.Tx) error {
		b := tx.Bucket(dataplaneSnapshotBucket)
		if b == nil {
			return nil
		}
		return b.ForEach(func(key, value []byte) error {
			keyCluster, kind, namespace, ok := decodeSnapshotKey(key)
			if !ok || keyCluster != cluster {
				return nil
			}
			cells = append(cells, persistedSnapshotCell{
				Kind:      ResourceKind(kind),
				Namespace: namespace,
				Payload:   append([]byte(nil), value...),
			})
			return nil
		})
	})
	return cells, err
}

func (p *boltSnapshotPersistence) ReplaceSignalHistory(cluster string, records map[string]SignalHistoryRecord) error {
	return replaceSignalRecords(p, dataplaneSignalBucket, cluster, records)
}

func (p *boltSnapshotPersistence) ReplaceSignalAcknowledgements(cluster string, records map[string]SignalAcknowledgementRecord) error {
	return replaceSignalRecords(p, dataplaneSignalAckBucket, cluster, records)
}

// A nil or empty replacement clears the entire context, including expired rows
// that were filtered from the manager's mirror. Keep the existing v1 keys.
func replaceSignalRecords[T SignalHistoryRecord | SignalAcknowledgementRecord](p *boltSnapshotPersistence, bucket []byte, cluster string, records map[string]T) error {
	if p == nil || p.db == nil || cluster == "" {
		return nil
	}
	prefix := signalHistoryKey(cluster, "")
	return p.db.Update(func(tx *bolt.Tx) error {
		b, err := tx.CreateBucketIfNotExists(bucket)
		if err != nil {
			return err
		}
		c := b.Cursor()
		// Seek again after deletion: Next can skip the successor.
		for k, _ := c.Seek(prefix); bytes.HasPrefix(k, prefix); k, _ = c.Seek(prefix) {
			if err := c.Delete(); err != nil {
				return err
			}
		}
		for key, rec := range records {
			if key == "" {
				return errors.New("signal key is required")
			}
			payload, err := json.Marshal(rec)
			if err != nil {
				return err
			}
			if err := b.Put(signalHistoryKey(cluster, key), payload); err != nil {
				return err
			}
		}
		return nil
	})
}

func (p *boltSnapshotPersistence) LoadSignalHistory(cluster string) (map[string]SignalHistoryRecord, error) {
	if p == nil || p.db == nil {
		return nil, nil
	}
	out := map[string]SignalHistoryRecord{}
	prefix := signalHistoryKey(cluster, "")
	err := p.db.View(func(tx *bolt.Tx) error {
		b := tx.Bucket(dataplaneSignalBucket)
		if b == nil {
			return nil
		}
		c := b.Cursor()
		for key, value := c.Seek(prefix); key != nil && bytes.HasPrefix(key, prefix); key, value = c.Next() {
			signalKey := strings.TrimPrefix(string(key), string(prefix))
			if signalKey == "" {
				continue
			}
			var rec SignalHistoryRecord
			if err := json.Unmarshal(value, &rec); err != nil {
				return err
			}
			out[signalKey] = rec
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

func (p *boltSnapshotPersistence) UpsertSignalHistory(cluster string, updates map[string]SignalHistoryRecord) error {
	if p == nil || p.db == nil || len(updates) == 0 {
		return nil
	}
	return p.db.Update(func(tx *bolt.Tx) error {
		b, err := tx.CreateBucketIfNotExists(dataplaneSignalBucket)
		if err != nil {
			return err
		}
		for key, rec := range updates {
			payload, err := json.Marshal(rec)
			if err != nil {
				return err
			}
			if err := b.Put(signalHistoryKey(cluster, key), payload); err != nil {
				return err
			}
		}
		return nil
	})
}

func (p *boltSnapshotPersistence) DeleteSignalHistory(cluster, key string) error {
	if p == nil || p.db == nil || cluster == "" || key == "" {
		return nil
	}
	return p.db.Update(func(tx *bolt.Tx) error {
		b := tx.Bucket(dataplaneSignalBucket)
		if b == nil {
			return nil
		}
		return b.Delete(signalHistoryKey(cluster, key))
	})
}

func (p *boltSnapshotPersistence) PruneSignalHistoryOlderThan(cluster string, maxAge time.Duration) error {
	if p == nil || p.db == nil || maxAge <= 0 {
		return nil
	}
	cutoff := time.Now().UTC().Add(-maxAge).Unix()
	return p.db.Update(func(tx *bolt.Tx) error {
		b := tx.Bucket(dataplaneSignalBucket)
		if b == nil {
			return nil
		}
		var deleteKeys [][]byte
		if cluster == "" {
			if err := b.ForEach(func(key, value []byte) error {
				var rec SignalHistoryRecord
				if err := json.Unmarshal(value, &rec); err != nil {
					return err
				}
				if rec.LastSeenAt > 0 && rec.LastSeenAt < cutoff {
					deleteKeys = append(deleteKeys, append([]byte(nil), key...))
				}
				return nil
			}); err != nil {
				return err
			}
		} else {
			prefix := signalHistoryKey(cluster, "")
			c := b.Cursor()
			for key, value := c.Seek(prefix); key != nil && bytes.HasPrefix(key, prefix); key, value = c.Next() {
				var rec SignalHistoryRecord
				if err := json.Unmarshal(value, &rec); err != nil {
					return err
				}
				if rec.LastSeenAt > 0 && rec.LastSeenAt < cutoff {
					deleteKeys = append(deleteKeys, append([]byte(nil), key...))
				}
			}
		}
		for _, key := range deleteKeys {
			if err := b.Delete(key); err != nil {
				return err
			}
		}
		return nil
	})
}

func (p *boltSnapshotPersistence) LoadSignalAcknowledgements(cluster string) (map[string]SignalAcknowledgementRecord, error) {
	if p == nil || p.db == nil {
		return nil, nil
	}
	out := map[string]SignalAcknowledgementRecord{}
	prefix := signalHistoryKey(cluster, "")
	err := p.db.View(func(tx *bolt.Tx) error {
		b := tx.Bucket(dataplaneSignalAckBucket)
		if b == nil {
			return nil
		}
		c := b.Cursor()
		for key, value := c.Seek(prefix); key != nil && bytes.HasPrefix(key, prefix); key, value = c.Next() {
			signalKey := strings.TrimPrefix(string(key), string(prefix))
			if signalKey == "" {
				continue
			}
			var rec SignalAcknowledgementRecord
			if err := json.Unmarshal(value, &rec); err != nil {
				return err
			}
			out[signalKey] = rec
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

func (p *boltSnapshotPersistence) UpsertSignalAcknowledgement(cluster, key string, rec SignalAcknowledgementRecord) error {
	if p == nil || p.db == nil || cluster == "" || key == "" {
		return nil
	}
	return p.db.Update(func(tx *bolt.Tx) error {
		b, err := tx.CreateBucketIfNotExists(dataplaneSignalAckBucket)
		if err != nil {
			return err
		}
		payload, err := json.Marshal(rec)
		if err != nil {
			return err
		}
		return b.Put(signalHistoryKey(cluster, key), payload)
	})
}

func (p *boltSnapshotPersistence) DeleteSignalAcknowledgement(cluster, key string) error {
	if p == nil || p.db == nil || cluster == "" || key == "" {
		return nil
	}
	return p.db.Update(func(tx *bolt.Tx) error {
		b := tx.Bucket(dataplaneSignalAckBucket)
		if b == nil {
			return nil
		}
		return b.Delete(signalHistoryKey(cluster, key))
	})
}

func (p *boltSnapshotPersistence) PruneSignalAcknowledgementsOlderThan(cluster string, maxAge time.Duration) error {
	if p == nil || p.db == nil || maxAge <= 0 {
		return nil
	}
	cutoff := time.Now().UTC().Add(-maxAge).Unix()
	return p.db.Update(func(tx *bolt.Tx) error {
		b := tx.Bucket(dataplaneSignalAckBucket)
		if b == nil {
			return nil
		}
		var deleteKeys [][]byte
		visit := func(key, value []byte) error {
			var rec SignalAcknowledgementRecord
			if err := json.Unmarshal(value, &rec); err != nil {
				return err
			}
			last := rec.UpdatedAt
			if last <= 0 {
				last = rec.AcknowledgedAt
			}
			if last > 0 && last < cutoff {
				deleteKeys = append(deleteKeys, append([]byte(nil), key...))
			}
			return nil
		}
		if cluster == "" {
			if err := b.ForEach(visit); err != nil {
				return err
			}
		} else {
			prefix := signalHistoryKey(cluster, "")
			c := b.Cursor()
			for key, value := c.Seek(prefix); key != nil && bytes.HasPrefix(key, prefix); key, value = c.Next() {
				if err := visit(key, value); err != nil {
					return err
				}
			}
		}
		for _, key := range deleteKeys {
			if err := b.Delete(key); err != nil {
				return err
			}
		}
		return nil
	})
}

func (p *boltSnapshotPersistence) LoadSignalSuppressions(cluster string) (map[string]SignalSuppressionRecord, error) {
	if p == nil || p.db == nil || cluster == "" {
		return nil, nil
	}
	out := map[string]SignalSuppressionRecord{}
	prefix, err := signalSuppressionContextPrefix(cluster)
	if err != nil {
		return nil, err
	}
	err = p.db.View(func(tx *bolt.Tx) error {
		b := tx.Bucket(dataplaneSignalSuppressionBucket)
		if b == nil {
			return nil
		}
		c := b.Cursor()
		for encodedKey, value := c.Seek(prefix); encodedKey != nil && bytes.HasPrefix(encodedKey, prefix); encodedKey, value = c.Next() {
			encodedCluster, historyKey, err := decodeSignalSuppressionKey(encodedKey)
			if err != nil {
				return err
			}
			if encodedCluster != cluster {
				return fmt.Errorf("signal suppression key context mismatch: got %q, want %q", encodedCluster, cluster)
			}
			var rec SignalSuppressionRecord
			if err := json.Unmarshal(value, &rec); err != nil {
				return err
			}
			out[historyKey] = rec
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

func (p *boltSnapshotPersistence) UpsertSignalSuppression(cluster, key string, rec SignalSuppressionRecord) error {
	if p == nil || p.db == nil || cluster == "" || key == "" {
		return nil
	}
	payload, err := json.Marshal(rec)
	if err != nil {
		return err
	}
	encodedKey, err := encodeSignalSuppressionKey(cluster, key)
	if err != nil {
		return err
	}
	return p.db.Update(func(tx *bolt.Tx) error {
		b, err := tx.CreateBucketIfNotExists(dataplaneSignalSuppressionBucket)
		if err != nil {
			return err
		}
		return b.Put(encodedKey, payload)
	})
}

func (p *boltSnapshotPersistence) DeleteSignalSuppression(cluster, key string) error {
	if p == nil || p.db == nil || cluster == "" || key == "" {
		return nil
	}
	encodedKey, err := encodeSignalSuppressionKey(cluster, key)
	if err != nil {
		return err
	}
	return p.db.Update(func(tx *bolt.Tx) error {
		b := tx.Bucket(dataplaneSignalSuppressionBucket)
		if b == nil {
			return nil
		}
		return b.Delete(encodedKey)
	})
}

func (p *boltSnapshotPersistence) ReplaceSignalSuppressions(cluster string, records map[string]SignalSuppressionRecord) error {
	if p == nil || p.db == nil || cluster == "" {
		return nil
	}
	prefix, err := signalSuppressionContextPrefix(cluster)
	if err != nil {
		return err
	}
	return p.db.Update(func(tx *bolt.Tx) error {
		b, err := tx.CreateBucketIfNotExists(dataplaneSignalSuppressionBucket)
		if err != nil {
			return err
		}
		c := b.Cursor()
		for encodedKey, _ := c.Seek(prefix); encodedKey != nil && bytes.HasPrefix(encodedKey, prefix); encodedKey, _ = c.Next() {
			if err := c.Delete(); err != nil {
				return err
			}
		}
		for key, rec := range records {
			encodedKey, err := encodeSignalSuppressionKey(cluster, key)
			if err != nil {
				return err
			}
			payload, err := json.Marshal(rec)
			if err != nil {
				return err
			}
			if err := b.Put(encodedKey, payload); err != nil {
				return err
			}
		}
		return nil
	})
}

func (p *boltSnapshotPersistence) PruneSignalSuppressions(cluster string, now time.Time, maxAge time.Duration) error {
	if p == nil || p.db == nil {
		return nil
	}
	now = now.UTC()
	cutoff := int64(0)
	if maxAge > 0 {
		cutoff = now.Add(-maxAge).Unix()
	}
	return p.db.Update(func(tx *bolt.Tx) error {
		b := tx.Bucket(dataplaneSignalSuppressionBucket)
		if b == nil {
			return nil
		}
		deleteKeys := make([][]byte, 0)
		visit := func(key, value []byte) error {
			if _, _, err := decodeSignalSuppressionKey(key); err != nil {
				deleteKeys = append(deleteKeys, append([]byte(nil), key...))
				return nil
			}
			var rec SignalSuppressionRecord
			if err := json.Unmarshal(value, &rec); err != nil {
				deleteKeys = append(deleteKeys, append([]byte(nil), key...))
				return nil
			}
			if _, ok := normalizeImportedSignalSuppression(rec, now); !ok || (cutoff > 0 && rec.UpdatedAt < cutoff) {
				deleteKeys = append(deleteKeys, append([]byte(nil), key...))
			}
			return nil
		}
		if cluster == "" {
			if err := b.ForEach(visit); err != nil {
				return err
			}
		} else {
			prefix, err := signalSuppressionContextPrefix(cluster)
			if err != nil {
				return err
			}
			c := b.Cursor()
			for key, value := c.Seek(prefix); key != nil && bytes.HasPrefix(key, prefix); key, value = c.Next() {
				if err := visit(key, value); err != nil {
					return err
				}
			}
		}
		for _, key := range deleteKeys {
			if err := b.Delete(key); err != nil {
				return err
			}
		}
		return nil
	})
}

func signalSuppressionContextPrefix(cluster string) ([]byte, error) {
	if cluster == "" {
		return nil, errors.New("signal suppression context is required")
	}
	maxInt := int(^uint(0) >> 1)
	if uint64(len(cluster)) > uint64(^uint32(0)) || len(cluster) > maxInt-5 {
		return nil, errors.New("signal suppression context is too large")
	}
	prefix := make([]byte, 1+4+len(cluster))
	prefix[0] = signalSuppressionKeyEncodingVersion
	binary.BigEndian.PutUint32(prefix[1:5], uint32(len(cluster)))
	copy(prefix[5:], cluster)
	return prefix, nil
}

func encodeSignalSuppressionKey(cluster, key string) ([]byte, error) {
	if key == "" {
		return nil, errors.New("signal suppression key is required")
	}
	prefix, err := signalSuppressionContextPrefix(cluster)
	if err != nil {
		return nil, err
	}
	if len(key) > int(^uint(0)>>1)-len(prefix) {
		return nil, errors.New("signal suppression key is too large")
	}
	encoded := make([]byte, len(prefix)+len(key))
	copy(encoded, prefix)
	copy(encoded[len(prefix):], key)
	return encoded, nil
}

func decodeSignalSuppressionKey(encoded []byte) (string, string, error) {
	if len(encoded) < 7 {
		return "", "", errors.New("invalid signal suppression key: too short")
	}
	if encoded[0] != signalSuppressionKeyEncodingVersion {
		return "", "", fmt.Errorf("invalid signal suppression key version %d", encoded[0])
	}
	clusterLen := uint64(binary.BigEndian.Uint32(encoded[1:5]))
	if clusterLen == 0 {
		return "", "", errors.New("invalid signal suppression key: empty context")
	}
	if clusterLen > uint64(len(encoded)-6) {
		return "", "", errors.New("invalid signal suppression key: truncated context or empty key")
	}
	keyOffset := 5 + int(clusterLen)
	return string(encoded[5:keyOffset]), string(encoded[keyOffset:]), nil
}

func (p *boltSnapshotPersistence) SearchNamePrefix(prefix string, limit int) ([]dataplaneSearchRow, error) {
	if p == nil || p.db == nil || limit <= 0 {
		return nil, nil
	}
	seek := []byte(strings.ToLower(prefix))
	rows := make([]dataplaneSearchRow, 0, limit)
	err := p.db.View(func(tx *bolt.Tx) error {
		b := tx.Bucket(dataplaneSearchBucket)
		if b == nil {
			return nil
		}
		c := b.Cursor()
		for key, value := c.Seek(seek); key != nil && bytes.HasPrefix(key, seek) && len(rows) < limit; key, value = c.Next() {
			var row dataplaneSearchRow
			if err := json.Unmarshal(value, &row); err != nil {
				return err
			}
			rows = append(rows, row)
		}
		return nil
	})
	return rows, err
}

func (p *boltSnapshotPersistence) SearchName(cluster string, query string, limit int, offset int, scopes ...SearchScope) ([]dataplaneSearchRow, error) {
	if p == nil || p.db == nil || limit <= 0 {
		return nil, nil
	}
	if offset < 0 {
		offset = 0
	}
	terms := searchQueryTerms(query)
	if len(terms) == 0 {
		return nil, nil
	}
	scope := effectiveSearchScope(query, scopes)
	matchesKey := scope.indexKeyMatcher(cluster)
	// Do not preallocate from an untrusted offset.
	var selected searchRowHeap
	bound := limit + offset
	if bound < limit {
		return nil, nil
	}
	err := p.db.View(func(tx *bolt.Tx) error {
		b := tx.Bucket(dataplaneSearchBucket)
		if b == nil {
			return nil
		}
		c := b.Cursor()
		for key, value := c.First(); key != nil; key, value = c.Next() {
			if !matchesKey(key) {
				continue
			}
			var row dataplaneSearchRow
			if err := json.Unmarshal(value, &row); err != nil {
				return err
			}
			if (cluster != "" && row.Cluster != cluster) || !scope.matchesNamespace(row.Namespace) {
				continue
			}
			matchReason, ok := searchRowMatchReason(row, terms)
			if !ok {
				continue
			}
			row.MatchReason = matchReason
			if len(selected) < bound {
				heap.Push(&selected, row)
			} else if searchRowLess(row, selected[0]) {
				selected[0] = row
				heap.Fix(&selected, 0)
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	rows := []dataplaneSearchRow(selected)
	sortSearchRows(rows)
	if offset >= len(rows) {
		return nil, nil
	}
	end := offset + limit
	if end > len(rows) {
		end = len(rows)
	}
	return rows[offset:end], nil
}

type dataplaneSearchRow struct {
	Cluster        string `json:"cluster"`
	Kind           string `json:"kind"`
	Namespace      string `json:"namespace,omitempty"`
	Name           string `json:"name"`
	ObservedAt     string `json:"observedAt,omitempty"`
	HealthBucket   string `json:"healthBucket,omitempty"`
	ListStatus     string `json:"listStatus,omitempty"`
	SignalSeverity string `json:"signalSeverity,omitempty"`
	SignalCount    int    `json:"signalCount,omitempty"`
	NeedsAttention bool   `json:"needsAttention,omitempty"`
	MatchReason    string `json:"matchReason,omitempty"`
}

func searchKindPriority(kind string) int {
	switch ResourceKind(kind) {
	case ResourceKindHelmReleases:
		return 0
	case ResourceKindDeployments:
		return 1
	case ResourceKindReplicaSets, ResourceKindDaemonSets, ResourceKindStatefulSets:
		return 2
	default:
		return 3
	}
}

func deleteCellIndex(search, cells *bolt.Bucket, cellKey []byte) error {
	raw := cells.Get(cellKey)
	if raw == nil {
		return nil
	}
	var keys [][]byte
	if err := json.Unmarshal(raw, &keys); err != nil {
		return err
	}
	for _, key := range keys {
		if err := search.Delete(key); err != nil {
			return err
		}
	}
	return cells.Delete(cellKey)
}

func signalHistoryKey(cluster, key string) []byte {
	return []byte(cluster + searchKeySeparator + key)
}

func searchRowsFromSnapshot(cluster string, kind ResourceKind, namespace string, snap any) []dataplaneSearchRow {
	v := reflect.ValueOf(snap)
	if v.Kind() == reflect.Pointer {
		if v.IsNil() {
			return nil
		}
		v = v.Elem()
	}
	if v.Kind() != reflect.Struct {
		return nil
	}
	items := v.FieldByName("Items")
	if !items.IsValid() || items.Kind() != reflect.Slice {
		return nil
	}
	observedAt := ""
	if meta := v.FieldByName("Meta"); meta.IsValid() && meta.Kind() == reflect.Struct {
		if observed := meta.FieldByName("ObservedAt"); observed.IsValid() && observed.CanInterface() {
			if ts, ok := observed.Interface().(time.Time); ok && !ts.IsZero() {
				observedAt = ts.UTC().Format(time.RFC3339Nano)
			}
		}
	}
	rows := make([]dataplaneSearchRow, 0, items.Len())
	for i := 0; i < items.Len(); i++ {
		item := items.Index(i)
		if item.Kind() == reflect.Pointer {
			if item.IsNil() {
				continue
			}
			item = item.Elem()
		}
		if item.Kind() != reflect.Struct {
			continue
		}
		name := stringField(item, "Name")
		if name == "" {
			continue
		}
		ns := stringField(item, "Namespace")
		if ns == "" {
			ns = namespace
		}
		rows = append(rows, dataplaneSearchRow{
			Cluster:        cluster,
			Kind:           string(kind),
			Namespace:      ns,
			Name:           name,
			ObservedAt:     observedAt,
			HealthBucket:   firstNonEmptyStringField(item, "HealthBucket", "ListHealthHint", "HealthReason"),
			ListStatus:     stringField(item, "ListStatus"),
			SignalSeverity: stringField(item, "ListSignalSeverity"),
			SignalCount:    intField(item, "ListSignalCount"),
			NeedsAttention: searchRowNeedsAttention(item),
		})
	}
	return rows
}

func persistedSnapshotObservedAt(payload []byte) (time.Time, bool) {
	var envelope struct {
		Meta struct {
			ObservedAt time.Time
		}
	}
	if err := json.Unmarshal(payload, &envelope); err != nil {
		return time.Time{}, false
	}
	if envelope.Meta.ObservedAt.IsZero() {
		return time.Time{}, false
	}
	return envelope.Meta.ObservedAt.UTC(), true
}

func stringField(v reflect.Value, name string) string {
	f := v.FieldByName(name)
	if !f.IsValid() || f.Kind() != reflect.String {
		return ""
	}
	return f.String()
}

func firstNonEmptyStringField(v reflect.Value, names ...string) string {
	for _, name := range names {
		if value := stringField(v, name); value != "" {
			return value
		}
	}
	return ""
}

func intField(v reflect.Value, name string) int {
	f := v.FieldByName(name)
	if !f.IsValid() {
		return 0
	}
	switch f.Kind() {
	case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64:
		return int(f.Int())
	case reflect.Uint, reflect.Uint8, reflect.Uint16, reflect.Uint32, reflect.Uint64:
		return int(f.Uint())
	default:
		return 0
	}
}

func boolField(v reflect.Value, name string) bool {
	f := v.FieldByName(name)
	if !f.IsValid() || f.Kind() != reflect.Bool {
		return false
	}
	return f.Bool()
}

func searchRowNeedsAttention(v reflect.Value) bool {
	if boolField(v, "NeedsAttention") {
		return true
	}
	if intField(v, "ListSignalCount") > 0 {
		return true
	}
	switch strings.ToLower(firstNonEmptyStringField(v, "HealthBucket", "ListHealthHint")) {
	case "degraded", "problem", "attention", "warning", "critical":
		return true
	default:
		return false
	}
}

func snapshotKey(cluster string, kind ResourceKind, namespace string) []byte {
	return []byte(strings.Join([]string{keyPart(cluster), keyPart(string(kind)), keyPart(namespace)}, "/"))
}

func decodeSnapshotKey(key []byte) (cluster string, kind string, namespace string, ok bool) {
	parts := strings.Split(string(key), "/")
	if len(parts) != 3 {
		return "", "", "", false
	}
	cluster, err := decodeKeyPart(parts[0])
	if err != nil {
		return "", "", "", false
	}
	kind, err = decodeKeyPart(parts[1])
	if err != nil {
		return "", "", "", false
	}
	namespace, err = decodeKeyPart(parts[2])
	if err != nil {
		return "", "", "", false
	}
	return cluster, kind, namespace, true
}

func searchIndexKey(row dataplaneSearchRow) []byte {
	normalized := strings.ToLower(row.Name)
	return []byte(strings.Join([]string{
		normalized,
		keyPart(row.Cluster),
		keyPart(row.Kind),
		keyPart(row.Namespace),
		keyPart(row.Name),
	}, searchKeySeparator))
}

func keyPart(s string) string {
	return base64.RawURLEncoding.EncodeToString([]byte(s))
}

func decodeKeyPart(s string) (string, error) {
	raw, err := base64.RawURLEncoding.DecodeString(s)
	if err != nil {
		return "", err
	}
	return string(raw), nil
}

func markPersistedSnapshot[I any](snap *Snapshot[I], maxAge time.Duration) bool {
	if snap == nil || snap.Meta.ObservedAt.IsZero() {
		return false
	}
	if maxAge > 0 && time.Since(snap.Meta.ObservedAt) > maxAge {
		return false
	}
	_, snap.restoredComplete = historyPublishedMetadata(*snap)
	snap.Meta.Freshness = FreshnessClassStale
	if snap.Meta.Degradation == "" || snap.Meta.Degradation == DegradationClassNone {
		snap.Meta.Degradation = DegradationClassMinor
	}
	if snap.Meta.Coverage == "" {
		snap.Meta.Coverage = CoverageClassUnknown
	}
	if snap.Meta.Completeness == "" {
		snap.Meta.Completeness = CompletenessClassUnknown
	}
	return true
}

func persistedSnapshotFallback[I any](persisted Snapshot[I], live Snapshot[I]) Snapshot[I] {
	if live.Err != nil {
		persisted.Err = live.Err
	}
	if persisted.Err == nil {
		n := NormalizeError(errors.New("live refresh failed; using persisted dataplane snapshot"))
		persisted.Err = &n
	}
	persisted.Meta.Freshness = FreshnessClassStale
	persisted.Meta.Degradation = WorstDegradation(persisted.Meta.Degradation, DegradationClassMinor)
	return persisted
}

func staleCachedSnapshotFallback[I any](cached Snapshot[I], live Snapshot[I]) Snapshot[I] {
	if live.Err != nil {
		cached.Err = live.Err
	}
	if cached.Err == nil {
		n := NormalizeError(errors.New("live refresh failed; using cached dataplane snapshot"))
		cached.Err = &n
	}
	cached.Meta.Freshness = FreshnessClassStale
	cached.Meta.Degradation = WorstDegradation(cached.Meta.Degradation, DegradationClassMinor)
	return cached
}

func persistenceOpenError(err error) error {
	if err == nil {
		return nil
	}
	return fmt.Errorf("open dataplane persistence: %w", err)
}
