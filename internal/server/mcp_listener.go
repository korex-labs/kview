package server

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"os"
	"path/filepath"
	"time"
)

func (c *mcpControl) binding(name string) (string, bool) { return c.server.mgr.MCPBinding(name) }

// OpenMCPStorage is only called on the real loopback listener before serving.
// A missing or locked store must not prevent session-only grants or UI startup.
func OpenMCPStorage(handler http.Handler) (func() error, error) {
	c, ok := handler.(*mcpControl)
	if !ok {
		return nil, nil
	}
	base, err := os.UserConfigDir()
	if err != nil {
		return nil, err
	}
	id := sha256.Sum256([]byte(c.host))
	dir := filepath.Join(base, "kview", "mcp", hex.EncodeToString(id[:]))
	if err = c.openGrantStore(dir); err != nil {
		return nil, err
	}
	return c.store.Close, nil
}

type mcpNamespaceSource interface {
	MCPNamespaces(context.Context, string, func(string) bool) ([]string, string, bool, error)
}

// UI-only suggestions. An empty cache never implies access to all namespaces.
func (c *mcpControl) namespaceOptions(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.WriteHeader(405)
		return
	}
	name := r.Header.Get("X-Kview-Context")
	if len(r.Header.Values("X-Kview-Context")) != 1 || name == "" {
		w.WriteHeader(400)
		return
	}
	if _, ok := c.server.mgr.ContextInfo(name); !ok {
		w.WriteHeader(404)
		return
	}
	source, ok := c.source.(mcpNamespaceSource)
	if !ok {
		w.WriteHeader(503)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()
	names, origin, cut, err := source.MCPNamespaces(ctx, name, func(string) bool { return true })
	if err != nil || ctx.Err() != nil {
		w.WriteHeader(503)
		return
	}
	writeJSON(w, 200, mcpObject{"context": name, "namespaces": names, "source": origin, "truncated": cut})
}
