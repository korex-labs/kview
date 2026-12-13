package server

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"io"
	"mime"
	"net"
	"net/http"
	"slices"
	"sync"
	"time"

	"k8s.io/apimachinery/pkg/util/validation"
)

// The control plane belongs to the local listener, not a settings profile.
// A grant is immutable after publication except for its revocation flag.
type mcpControl struct {
	server *Server
	next   http.Handler
	host   string
	source mcpSource
	mu     sync.Mutex
	active *mcpAccess
}

type mcpScope struct {
	AllContexts   bool     `json:"allContexts"`
	Contexts      []string `json:"contexts"`
	AllNamespaces bool     `json:"allNamespaces"`
	Namespaces    []string `json:"namespaces"`
}
type mcpGrant struct {
	mcpScope
	ID        string    `json:"id"`
	ExpiresAt time.Time `json:"expiresAt"`
}

func (g mcpGrant) info() mcpObject {
	result := mcpObject{"readOnly": true, "expiresAt": g.ExpiresAt.UTC().Format(time.RFC3339)}
	if !g.AllContexts && !g.AllNamespaces && len(g.Contexts) == 1 && len(g.Namespaces) == 1 {
		result["context"], result["namespace"] = g.Contexts[0], g.Namespaces[0]
	} else {
		result["scope"] = g.mcpScope
	}
	return mcpText(result)
}

// All contexts is resolved once at issue time. Calls never select an implicit
// context, accept a wildcard or fan out over multiple namespaces.
func (g mcpGrant) allows(name, ns string) bool {
	return name != "" && name != "*" && slices.Contains(g.Contexts, name) && len(validation.IsDNS1123Label(ns)) == 0 && (g.AllNamespaces || slices.Contains(g.Namespaces, ns))
}

func (s *mcpScope) resolve(available []string) bool {
	if s.AllContexts != (len(s.Contexts) == 0) || s.AllNamespaces != (len(s.Namespaces) == 0) {
		return false
	}
	if s.AllContexts {
		s.Contexts = available
	}
	if len(s.Contexts) == 0 {
		return false
	}
	for _, name := range s.Contexts {
		if name == "" || name == "*" || len(name) > 512 || !slices.Contains(available, name) {
			return false
		}
	}
	for _, ns := range s.Namespaces {
		if len(validation.IsDNS1123Label(ns)) != 0 {
			return false
		}
	}
	data, err := json.Marshal(s)
	return err == nil && len(data) <= 120<<10
}

func (c *mcpControl) issue(scope mcpScope, duration time.Duration, key []byte) *mcpAccess {
	expires := time.Now().Add(duration)
	var id [16]byte
	rand.Read(id[:])
	grant := mcpGrant{scope, hex.EncodeToString(id[:]), expires.UTC()}
	return &mcpAccess{source: c.source, host: c.host, grant: grant, digest: sha256.Sum256(key), expires: expires, busy: make(chan struct{}, 1)}
}

func (c *mcpControl) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	switch r.URL.Path {
	case "/api/mcp/access":
		c.settings(w, r)
	case "/mcp":
		c.mu.Lock()
		a := c.active
		c.mu.Unlock()
		if a == nil {
			w.Header().Set("Cache-Control", "no-store")
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		a.ServeHTTP(w, r)
	default:
		c.next.ServeHTTP(w, r)
	}
}

func (c *mcpControl) settings(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	peer, _, err := net.SplitHostPort(r.RemoteAddr)
	origins := r.Header.Values("Origin")
	if err != nil || !net.ParseIP(peer).IsLoopback() || r.Host != c.host || r.URL.RawQuery != "" || len(origins) > 1 || (len(origins) == 1 && origins[0] != "http://"+c.host) {
		w.WriteHeader(403)
		return
	}
	if c.server.token == "" || len(r.Header.Values("Authorization")) != 1 || subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+c.server.token)) != 1 {
		w.WriteHeader(401)
		return
	}
	var create struct {
		mcpScope
		DurationMinutes int `json:"durationMinutes"`
	}
	var revoke struct {
		ID string `json:"id"`
	}
	switch r.Method {
	case http.MethodGet:
	case http.MethodPost, http.MethodDelete:
		var target any = &create
		if r.Method == http.MethodDelete {
			target = &revoke
		}
		media, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10))
		dec.DisallowUnknownFields()
		if media != "application/json" || dec.Decode(target) != nil || dec.Decode(new(any)) != io.EOF {
			w.WriteHeader(400)
			return
		}
	default:
		w.WriteHeader(405)
		return
	}
	available := []string{}
	for _, ctx := range c.server.mgr.ListContexts() {
		available = append(available, ctx.Name)
	}
	slices.Sort(available)
	result := mcpObject{"available": true, "endpoint": "http://" + c.host + "/mcp", "availableContexts": available, "grant": nil}
	if r.Method == http.MethodPost && (!slices.Contains([]int{15, 60, 240}, create.DurationMinutes) || !create.resolve(available)) {
		w.WriteHeader(400)
		return
	}
	c.mu.Lock()
	if c.active != nil && !time.Now().Before(c.active.expires) {
		c.active = nil
	}
	switch r.Method {
	case http.MethodPost:
		if c.active != nil {
			c.mu.Unlock()
			w.WriteHeader(409)
			return
		}
		var raw [32]byte
		rand.Read(raw[:])
		key := hex.AppendEncode(nil, raw[:])
		clear(raw[:])
		defer clear(key)
		c.active = c.issue(create.mcpScope, time.Duration(create.DurationMinutes)*time.Minute, key)
		result["key"] = string(key)
	case http.MethodDelete:
		if c.active == nil || revoke.ID != c.active.grant.ID {
			c.mu.Unlock()
			w.WriteHeader(409)
			return
		}
		c.active.revoked.Store(true)
		c.active = nil
	}
	if c.active != nil {
		// Settings uses empty lists for All; the agent needs resolved context names.
		grant := c.active.grant
		if grant.AllContexts {
			grant.Contexts = []string{}
		}
		if grant.AllNamespaces {
			grant.Namespaces = []string{}
		}
		result["grant"] = grant
	}
	c.mu.Unlock()
	writeJSON(w, 200, result)
}
