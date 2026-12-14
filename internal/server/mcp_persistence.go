package server

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	bolt "go.etcd.io/bbolt"
)

const mcpGrantFile = "grants.bbolt"
const mcpGrantBucket = "mcp-grants-v1"
const mcpGrantKey = "snapshot"

var errMCPGrantStore = errors.New("invalid MCP grant store")

type mcpGrantStore struct {
	db   *bolt.DB
	host string
}

func (s *mcpGrantStore) Close() error { return s.db.Close() }

// Only the verifier is durable. Never serialize an access, request or key.
type storedMCPGrant struct {
	Grant   mcpGrant
	Digest  [sha256.Size]byte
	Binding [sha256.Size]byte
}

type mcpGrantSnapshot struct {
	Listener string
	Grants   []storedMCPGrant
}

// Walk from the volume root, rejecting links before descending. Root also
// confines each open to its parent if a component is concurrently replaced.
func mcpGrantDirectory(dir string) (*os.Root, error) {
	if !filepath.IsAbs(dir) || filepath.Clean(dir) != dir || filepath.Dir(dir) == dir {
		return nil, errMCPGrantStore
	}
	base := filepath.VolumeName(dir) + string(filepath.Separator)
	root, err := os.OpenRoot(base)
	if err != nil {
		return nil, err
	}
	for _, part := range strings.Split(strings.TrimPrefix(dir, base), string(filepath.Separator)) {
		info, err := root.Lstat(part)
		if errors.Is(err, os.ErrNotExist) {
			if err = root.Mkdir(part, 0700); err == nil {
				info, err = root.Lstat(part)
			}
		}
		if err != nil || !info.IsDir() {
			_ = root.Close()
			return nil, errMCPGrantStore
		}
		child, err := root.OpenRoot(part)
		_ = root.Close()
		if err != nil {
			return nil, err
		}
		actual, err := child.Stat(".")
		if err != nil || !os.SameFile(info, actual) {
			_ = child.Close()
			return nil, errMCPGrantStore
		}
		root = child
	}
	info, err := root.Stat(".")
	if err != nil || info.Mode().Perm() != 0700 {
		_ = root.Close()
		return nil, errMCPGrantStore
	}
	return root, nil
}

func openMCPGrantDB(dir string) (*bolt.DB, bool, error) {
	root, err := mcpGrantDirectory(dir)
	if err != nil {
		return nil, false, err
	}
	defer func() { _ = root.Close() }()
	info, err := root.Lstat(mcpGrantFile)
	fresh := errors.Is(err, os.ErrNotExist)
	// bbolt initializes zero-length files even when they already existed.
	if !fresh && (err != nil || !info.Mode().IsRegular() || info.Mode().Perm() != 0600 || info.Size() == 0) {
		return nil, false, errMCPGrantStore
	}
	opts := &bolt.Options{Timeout: time.Second, OpenFile: func(_ string, flag int, mode os.FileMode) (*os.File, error) {
		if fresh {
			flag |= os.O_EXCL
		} else {
			flag &^= os.O_CREATE
		}
		f, err := root.OpenFile(mcpGrantFile, flag, mode)
		if err != nil {
			return nil, err
		}
		actual, err := f.Stat()
		if err != nil || !actual.Mode().IsRegular() || actual.Mode().Perm() != 0600 || (!fresh && (!os.SameFile(info, actual) || actual.Size() == 0)) {
			_ = f.Close()
			return nil, errMCPGrantStore
		}
		return f, nil
	}}
	path := filepath.Join(dir, mcpGrantFile)
	// Reject foreign schemas before a writable open can initialize a freelist.
	if !fresh {
		opts.ReadOnly = true
		db, err := bolt.Open(path, 0600, opts)
		if err != nil {
			return nil, false, err
		}
		err = db.View(func(tx *bolt.Tx) error { _, err := readMCPGrants(tx); return err })
		closeErr := db.Close()
		if err != nil || closeErr != nil {
			return nil, false, errMCPGrantStore
		}
		opts.ReadOnly = false
	}
	db, err := bolt.Open(path, 0600, opts)
	return db, fresh, err
}

// A single bounded, checksummed snapshot makes deletion (including the
// last grant) a replacement, not an upsert. The checksum detects damage,
// not malicious edits by the owner of the private configuration directory.
func readMCPGrants(tx *bolt.Tx) (mcpGrantSnapshot, error) {
	var snap mcpGrantSnapshot
	bucket := tx.Bucket([]byte(mcpGrantBucket))
	if bucket == nil || tx.ForEach(func(name []byte, _ *bolt.Bucket) error {
		if string(name) != mcpGrantBucket {
			return errMCPGrantStore
		}
		return nil
	}) != nil {
		return snap, errMCPGrantStore
	}
	cur := bucket.Cursor()
	k, v := cur.First()
	if string(k) != mcpGrantKey || len(v) <= sha256.Size || len(v) > maxMCPGrants*(128<<10) {
		return snap, errMCPGrantStore
	}
	if k, _ := cur.Next(); k != nil {
		return snap, errMCPGrantStore
	}
	data := v[sha256.Size:]
	sum := sha256.Sum256(data)
	if !bytes.Equal(sum[:], v[:sha256.Size]) || json.Unmarshal(data, &snap) != nil || snap.Grants == nil || len(snap.Grants) > maxMCPGrants {
		return snap, errMCPGrantStore
	}
	canonical, err := json.Marshal(snap)
	if err != nil || !bytes.Equal(data, canonical) {
		return snap, errMCPGrantStore
	}
	return snap, nil
}

func writeMCPGrants(tx *bolt.Tx, snap mcpGrantSnapshot) error {
	data, err := json.Marshal(snap)
	if err != nil || len(data)+sha256.Size > maxMCPGrants*(128<<10) {
		return errMCPGrantStore
	}
	sum := sha256.Sum256(data)
	return tx.Bucket([]byte(mcpGrantBucket)).Put([]byte(mcpGrantKey), append(sum[:], data...))
}

func (c *mcpControl) grantBinding(g mcpGrant) ([sha256.Size]byte, bool) {
	h := sha256.New()
	enc := json.NewEncoder(h)
	for _, name := range g.contexts() {
		fp, ok := c.binding(name)
		if !ok || fp == "" || enc.Encode([2]string{name, fp}) != nil {
			return [sha256.Size]byte{}, false
		}
	}
	return [sha256.Size]byte(h.Sum(nil)), true
}

func (r storedMCPGrant) valid() bool {
	g := r.Grant
	id, err := hex.DecodeString(g.ID)
	return err == nil && len(id) == 16 && hex.EncodeToString(id) == g.ID && g.Persistent && !g.ExpiresAt.IsZero() &&
		r.Digest != [sha256.Size]byte{} && r.Binding != [sha256.Size]byte{} &&
		utf8.ValidString(g.Label) && strings.TrimSpace(g.Label) == g.Label &&
		utf8.RuneCountInString(g.Label) <= 64 && strings.IndexFunc(g.Label, unicode.IsControl) < 0 &&
		g.validate(g.contexts(), true)
}

// Called once before serving, after any CLI grant is installed. Restore
// exactly the saved rules; All never expands to newly available contexts.
func (c *mcpControl) openGrantStore(dir string) error {
	if c.store != nil || c.host == "" {
		return errMCPGrantStore
	}
	db, fresh, err := openMCPGrantDB(dir)
	if err != nil {
		return err
	}
	defer func() {
		if c.store == nil {
			_ = db.Close()
		}
	}()
	snap := mcpGrantSnapshot{Listener: c.host, Grants: []storedMCPGrant{}}
	if !fresh {
		err = db.View(func(tx *bolt.Tx) error {
			var readErr error
			snap, readErr = readMCPGrants(tx)
			return readErr
		})
		if err != nil || snap.Listener != c.host {
			return errMCPGrantStore
		}
	}
	ids := map[string]bool{}
	digests := map[[sha256.Size]byte]bool{}
	for _, a := range c.active {
		ids[a.grant.ID] = true
		digests[a.digest] = true
	}
	var restored []*mcpAccess
	count := len(snap.Grants)
	keep := snap.Grants[:0]
	now := time.Now().UTC()
	for _, r := range snap.Grants {
		g := r.Grant
		if !r.valid() || ids[g.ID] || digests[r.Digest] {
			return errMCPGrantStore
		}
		ids[g.ID] = true
		digests[r.Digest] = true
		binding, ok := c.grantBinding(g)
		if !ok || binding != r.Binding || !now.Before(g.ExpiresAt) {
			continue
		}
		keep = append(keep, r)
		restored = append(restored, &mcpAccess{
			source: c.source, history: c.server.mcpSignalHistory, host: c.host,
			grant: g, digest: r.Digest, expires: g.ExpiresAt.UTC(), busy: make(chan struct{}, 1),
		})
	}
	if len(c.active)+len(restored) > maxMCPGrants {
		return errMCPGrantStore
	}
	// Commit retirement before publication so reverting kubeconfig cannot
	// bring back a previously observed stale grant.
	if fresh || len(keep) != count {
		snap.Grants = keep
		if err = db.Update(func(tx *bolt.Tx) error {
			if fresh {
				if _, err := tx.CreateBucket([]byte(mcpGrantBucket)); err != nil {
					return err
				}
			}
			return writeMCPGrants(tx, snap)
		}); err != nil {
			return err
		}
	}
	c.store = &mcpGrantStore{db: db, host: c.host}
	c.active = append(c.active, restored...)
	return nil
}

// Caller holds c.mu and publishes next only after the commit succeeds.
func (c *mcpControl) saveGrants(next []*mcpAccess) error {
	if c.store == nil || c.store.host != c.host || len(next) > maxMCPGrants {
		return errMCPGrantStore
	}
	snap := mcpGrantSnapshot{Listener: c.host, Grants: []storedMCPGrant{}}
	ids := map[string]bool{}
	digests := map[[sha256.Size]byte]bool{}
	now := time.Now()
	for _, a := range next {
		if a.revoked.Load() || !now.Before(a.grant.ExpiresAt) || !now.Before(a.expires) {
			continue
		}
		if ids[a.grant.ID] || digests[a.digest] {
			return errMCPGrantStore
		}
		ids[a.grant.ID] = true
		digests[a.digest] = true
		if !a.grant.Persistent {
			continue
		}
		binding, ok := c.grantBinding(a.grant)
		r := storedMCPGrant{Grant: a.grant, Digest: a.digest, Binding: binding}
		if !ok || a.host != c.host || !r.valid() {
			return errMCPGrantStore
		}
		snap.Grants = append(snap.Grants, r)
	}
	return c.store.db.Update(func(tx *bolt.Tx) error {
		old, err := readMCPGrants(tx)
		if err != nil || old.Listener != c.host {
			return errMCPGrantStore
		}
		for _, prev := range old.Grants {
			for _, r := range snap.Grants {
				if prev.Grant.ID == r.Grant.ID && prev.Binding != r.Binding {
					return errMCPGrantStore
				}
			}
		}
		return writeMCPGrants(tx, snap)
	})
}
