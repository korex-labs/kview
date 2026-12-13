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
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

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
	active []*mcpAccess
	store  *mcpGrantStore
}

const maxMCPGrants = 16

type mcpRule struct {
	Context       string   `json:"context"`
	AllNamespaces bool     `json:"allNamespaces"`
	Namespaces    []string `json:"namespaces"`
}
type mcpScope struct {
	History     bool      `json:"history,omitempty"`
	ResourceMap bool      `json:"resourceMap,omitempty"`
	AllContexts bool      `json:"allContexts"`
	Rules       []mcpRule `json:"rules"`
}
type mcpGrant struct {
	mcpScope
	Persistent bool      `json:"persistent"`
	Label      string    `json:"label"`
	ID         string    `json:"id"`
	ExpiresAt  time.Time `json:"expiresAt"`
}

func (s mcpScope) contexts() []string {
	names := make([]string, 0, len(s.Rules))
	for _, rule := range s.Rules {
		names = append(names, rule.Context)
	}
	return names
}
func (g mcpGrant) info() mcpObject {
	result := mcpObject{"readOnly": true, "expiresAt": g.ExpiresAt.UTC().Format(time.RFC3339)}
	if !g.AllContexts && len(g.Rules) == 1 && !g.Rules[0].AllNamespaces && len(g.Rules[0].Namespaces) == 1 {
		result["context"], result["namespace"] = g.Rules[0].Context, g.Rules[0].Namespaces[0]
	} else {
		result["scope"] = g.mcpScope
	}
	return mcpText(result)
}
func (g mcpGrant) allows(name, ns string) bool {
	if name == "" || name == "*" || len(validation.IsDNS1123Label(ns)) != 0 {
		return false
	}
	for _, rule := range g.Rules {
		if rule.Context == name {
			return rule.AllNamespaces || slices.Contains(rule.Namespaces, ns)
		}
	}
	return false
}

// All is an issue-time assertion, never a wildcard on restore.
func (s *mcpScope) validate(available []string, restore bool) bool {
	if len(s.Rules) == 0 || len(s.Rules) > len(available) || (s.AllContexts && !restore && len(s.Rules) != len(available)) {
		return false
	}
	known := make(map[string]bool, len(available))
	for _, name := range available {
		known[name] = true
	}
	for _, rule := range s.Rules {
		name := rule.Context
		if !known[name] || strings.TrimSpace(name) == "" || name == "*" || len(name) > 512 || rule.Namespaces == nil || rule.AllNamespaces != (len(rule.Namespaces) == 0) {
			return false
		}
		delete(known, name)
		seen := map[string]bool{}
		for _, ns := range rule.Namespaces {
			if seen[ns] || len(validation.IsDNS1123Label(ns)) != 0 {
				return false
			}
			seen[ns] = true
		}
	}
	data, err := json.Marshal(s)
	return err == nil && len(data) <= 120<<10
}

func (c *mcpControl) issue(scope mcpScope, duration time.Duration, key []byte) *mcpAccess {
	expires := time.Now().Add(duration)
	var id [16]byte
	rand.Read(id[:])
	grant := mcpGrant{mcpScope: scope, ID: hex.EncodeToString(id[:]), ExpiresAt: expires.UTC()}
	return &mcpAccess{history: c.server.mcpSignalHistory, source: c.source, host: c.host, grant: grant, digest: sha256.Sum256(key), expires: expires, busy: make(chan struct{}, 1)}
}

// Caller holds mu. Also retire grants whose wall deadline passed during suspend.
func (c *mcpControl) prune(now time.Time) {
	c.active = slices.DeleteFunc(c.active, func(a *mcpAccess) bool {
		if now.Before(a.expires) && now.Before(a.grant.ExpiresAt) {
			return false
		}
		a.revoked.Store(true)
		return true
	})
}

func (c *mcpControl) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	switch r.URL.Path {
	case "/api/mcp/access", "/api/mcp/namespaces":
		c.settings(w, r)
	case "/mcp":
		c.mu.Lock()
		c.prune(time.Now())
		var a *mcpAccess
		key, _ := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		hash := sha256.Sum256([]byte(key))
		for _, candidate := range c.active {
			if subtle.ConstantTimeCompare(hash[:], candidate.digest[:]) == 1 {
				a = candidate
			}
		}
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
	if r.URL.Path == "/api/mcp/namespaces" {
		c.namespaceOptions(w, r)
		return
	}
	var create struct {
		Persistent bool `json:"persistent"`
		mcpScope
		Label           string `json:"label"`
		DurationMinutes int    `json:"durationMinutes"`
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
	result := mcpObject{"available": true, "endpoint": "http://" + c.host + "/mcp", "availableContexts": available, "limit": maxMCPGrants, "persistenceAvailable": c.store != nil}
	create.Label = strings.TrimSpace(create.Label)
	if r.Method == http.MethodPost && (utf8.RuneCountInString(create.Label) > 64 || strings.IndexFunc(create.Label, unicode.IsControl) >= 0 || !slices.Contains([]int{15, 60, 240, 480, 720, 1440, 10080, 43200, 129600}, create.DurationMinutes) || !create.validate(available, false)) {
		w.WriteHeader(400)
		return
	}
	c.mu.Lock()
	c.prune(time.Now())
	switch r.Method {
	case http.MethodPost:
		if len(c.active) >= maxMCPGrants {
			c.mu.Unlock()
			w.WriteHeader(409)
			return
		}
		var raw [32]byte
		rand.Read(raw[:])
		key := hex.AppendEncode(nil, raw[:])
		clear(raw[:])
		defer clear(key)
		a := c.issue(create.mcpScope, time.Duration(create.DurationMinutes)*time.Minute, key)
		a.grant.Label = create.Label
		a.grant.Persistent = create.Persistent
		next := append(slices.Clone(c.active), a)
		if create.Persistent && (c.store == nil || c.saveGrants(next) != nil) {
			c.mu.Unlock()
			w.WriteHeader(503)
			return
		}
		c.active = next
		result["createdId"] = a.grant.ID
		result["key"] = string(key)
	case http.MethodDelete:
		i := slices.IndexFunc(c.active, func(a *mcpAccess) bool { return a.grant.ID == revoke.ID })
		if i < 0 {
			c.mu.Unlock()
			w.WriteHeader(409)
			return
		}
		next := slices.Delete(slices.Clone(c.active), i, i+1)
		if c.active[i].grant.Persistent && (c.store == nil || c.saveGrants(next) != nil) {
			c.mu.Unlock()
			w.WriteHeader(503)
			return
		}
		c.active[i].revoked.Store(true)
		c.active = next
	}
	grants := make([]mcpGrant, 0, len(c.active))
	for _, a := range c.active {
		grants = append(grants, a.grant)
	}
	result["grants"] = grants
	c.mu.Unlock()
	writeJSON(w, 200, result)
}
