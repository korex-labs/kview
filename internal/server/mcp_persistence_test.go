package server

import (
	"bytes"
	"crypto/sha256"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/korex-labs/kview/v5/internal/cluster"
	bolt "go.etcd.io/bbolt"
)

// Reuse the same synthetic kubeconfig path across restarts: its origin is
// deliberately part of the destination fingerprint. No Kubernetes requests.
func persistenceControl(t *testing.T, root, endpoint string, extra bool) *mcpControl {
	t.Helper()
	path := filepath.Join(root, "fixture.yaml")
	config := `apiVersion: v1
kind: Config
current-context: one
clusters:
- name: a
  cluster: {server: "https://` + endpoint + `"}
- name: b
  cluster: {server: "https://second.invalid"}
contexts:
- name: one
  context: {cluster: a, user: synthetic}
- name: two
  context: {cluster: b, user: synthetic}
`
	if extra {
		config += "- name: three\n  context: {cluster: b, user: synthetic}\n"
	}
	config += "users:\n- name: synthetic\n  user: {token: synthetic-config-token}\n"
	if err := os.WriteFile(path, []byte(config), 0600); err != nil {
		t.Fatal(err)
	}
	mgr, err := cluster.NewManagerWithLoggerAndConfig(discardLogger{}, path)
	if err != nil {
		t.Fatal(err)
	}
	return &mcpControl{server: &Server{mgr: mgr}, host: "127.0.0.1:10443", source: &settingsSource{}}
}

func persistenceGrant(c *mcpControl, key string) *mcpAccess {
	a := c.issue(mcpScope{History: true, ResourceMap: true, AllContexts: true, Rules: []mcpRule{{Context: "one", Namespaces: []string{"dev"}}, {Context: "two", AllNamespaces: true, Namespaces: []string{}}}}, time.Hour, []byte(key))
	a.grant.Persistent = true
	a.grant.Label = "fixture"
	return a
}

func openPersistence(t *testing.T, c *mcpControl, dir string) {
	t.Helper()
	if err := c.openGrantStore(dir); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = c.store.Close() })
}

func commitPersistence(t *testing.T, c *mcpControl, next ...*mcpAccess) {
	t.Helper()
	c.mu.Lock()
	defer c.mu.Unlock()
	if err := c.saveGrants(next); err != nil {
		t.Fatal(err)
	}
	c.active = next
}

func TestMCPGrantStoreRestartRevoke(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "private", "listener")
	c := persistenceControl(t, root, "first.invalid", false)
	openPersistence(t, c, dir)
	key := strings.Repeat("ab", 32)
	a := persistenceGrant(c, key)
	session := persistenceGrant(c, strings.Repeat("cd", 32))
	session.grant.Persistent = false
	commitPersistence(t, c, session, a)
	if err := c.store.Close(); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, mcpGrantFile)
	for name, want := range map[string]os.FileMode{dir: 0700, path: 0600} {
		if info, err := os.Stat(name); err != nil || info.Mode().Perm() != want {
			t.Fatal("wrong private mode")
		}
	}
	data, err := os.ReadFile(path)
	if err != nil || bytes.Contains(data, []byte(key)) || bytes.Contains(data, []byte(session.grant.ID)) || bytes.Contains(data, []byte("synthetic-config-token")) {
		t.Fatal("unexpected private data in store")
	}
	restarted := persistenceControl(t, root, "first.invalid", true)
	cli := persistenceGrant(restarted, "cli")
	cli.grant.Persistent = false
	restarted.active = []*mcpAccess{cli}
	openPersistence(t, restarted, dir)
	if len(restarted.active) != 2 || restarted.active[0] != cli {
		t.Fatal("session isolation")
	}
	got := restarted.active[1]
	if !reflect.DeepEqual(got.grant, a.grant) || got.digest != sha256.Sum256([]byte(key)) || !got.expires.Equal(a.grant.ExpiresAt) || got.host != restarted.host || got.source != restarted.source || got.history == nil || cap(got.busy) != 1 {
		t.Fatal("incomplete restart")
	}
	if got.grant.allows("three", "dev") || got.grant.allows("one", "prod") || !got.grant.allows("two", "prod") || !got.grant.allows("one", "dev") {
		t.Fatal("frozen scope changed")
	}
	commitPersistence(t, restarted, cli)
	got.revoked.Store(true)

	if err := restarted.store.Close(); err != nil {
		t.Fatal(err)
	}
	final := persistenceControl(t, root, "first.invalid", false)
	openPersistence(t, final, dir)
	if len(final.active) != 0 {
		t.Fatal("revoked grant restored")
	}
	commitPersistence(t, final, got)
	if err := final.store.Close(); err != nil {
		t.Fatal(err)
	}
	again := persistenceControl(t, root, "first.invalid", false)
	openPersistence(t, again, dir)
	if len(again.active) != 0 {
		t.Fatal("stale revoked pointer persisted")
	}
}

func TestMCPGrantStoreBindingIsolation(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "listener")
	c := persistenceControl(t, root, "first.invalid", false)
	openPersistence(t, c, dir)
	a := persistenceGrant(c, "one")
	b := persistenceGrant(c, "two")
	b.grant.AllContexts = false
	b.grant.Rules = b.grant.Rules[1:]
	commitPersistence(t, c, a, b)
	if err := c.store.Close(); err != nil {
		t.Fatal(err)
	}
	for _, endpoint := range []string{"changed.invalid", "first.invalid"} {
		next := persistenceControl(t, root, endpoint, false)
		openPersistence(t, next, dir)
		if len(next.active) != 1 || next.active[0].grant.ID != b.grant.ID {
			t.Fatal("binding drift did not permanently retire exactly the affected grant")
		}
		if err := next.store.Close(); err != nil {
			t.Fatal(err)
		}
	}
}

func TestMCPGrantStoreListenerAndCLIIsolation(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "listener")
	c := persistenceControl(t, root, "first.invalid", false)
	openPersistence(t, c, dir)
	a := persistenceGrant(c, "one")
	commitPersistence(t, c, a)
	if err := c.store.Close(); err != nil {
		t.Fatal(err)
	}
	other := persistenceControl(t, root, "first.invalid", false)
	other.host = "127.0.0.1:10444"
	if other.openGrantStore(dir) == nil || other.store != nil || len(other.active) != 0 {
		t.Fatal("listener mismatch accepted")
	}
	other.host = c.host
	cli := persistenceGrant(other, "one")
	cli.grant.Persistent = false
	other.active = []*mcpAccess{cli}
	if other.openGrantStore(dir) == nil || other.store != nil || len(other.active) != 1 || other.active[0] != cli || cli.revoked.Load() {
		t.Fatal("CLI digest collision accepted or session modified")
	}
	other.active = nil
	openPersistence(t, other, dir)
	if len(other.active) != 1 || other.active[0].grant.ID != a.grant.ID {
		t.Fatal("rejected opens changed disk")
	}
}

func TestMCPGrantStoreExpiryAndFailure(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "listener")
	c := persistenceControl(t, root, "first.invalid", false)
	openPersistence(t, c, dir)
	a := persistenceGrant(c, "one")
	b := persistenceGrant(c, "two")
	commitPersistence(t, c, a, b)
	if err := c.store.db.Update(func(tx *bolt.Tx) error {
		snap, err := readMCPGrants(tx)
		if err != nil {
			return err
		}
		snap.Grants[0].Grant.ExpiresAt = time.Now().UTC().Add(-time.Hour)
		return writeMCPGrants(tx, snap)
	}); err != nil {
		t.Fatal(err)
	}
	if err := c.store.Close(); err != nil {
		t.Fatal(err)
	}
	c.mu.Lock()
	err := c.saveGrants(nil)
	c.mu.Unlock()
	if err == nil || len(c.active) != 2 {
		t.Fatal("failed delete published")
	}
	next := persistenceControl(t, root, "first.invalid", false)
	openPersistence(t, next, dir)
	if len(next.active) != 1 || next.active[0].grant.ID != b.grant.ID {
		t.Fatal("wall expiry or failed deletion not preserved")
	}
}

func TestMCPGrantStoreRejectsUnsafePathsAndDamage(t *testing.T) {
	root := t.TempDir()
	c := persistenceControl(t, root, "first.invalid", false)
	dir := filepath.Join(root, "private")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	reject := func(path string) {
		t.Helper()
		if c.openGrantStore(path) == nil || c.store != nil || len(c.active) != 0 {
			t.Fatal("unsafe store accepted")
		}
	}
	reject("relative")
	link := filepath.Join(root, "link")
	if err := os.Symlink(dir, link); err != nil {
		t.Fatal(err)
	}
	reject(filepath.Join(link, "child"))
	path := filepath.Join(dir, mcpGrantFile)
	for _, bad := range [][]byte{nil, []byte("not a database")} {
		if err := os.WriteFile(path, bad, 0600); err != nil {
			t.Fatal(err)
		}
		reject(dir)
		if data, err := os.ReadFile(path); err != nil || !bytes.Equal(data, bad) {
			t.Fatal("damaged file overwritten")
		}
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(root, "target")
	if err := os.Symlink(target, path); err != nil {
		t.Fatal(err)
	}
	reject(dir)
	if _, err := os.Stat(target); !os.IsNotExist(err) {
		t.Fatal("followed symlink")
	}
}
