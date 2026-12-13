package cluster

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
)

// MCPBinding binds a saved scope to the configured destination and user entry,
// not to rotating credentials. It neither creates clients nor runs auth plugins.
func (m *Manager) MCPBinding(name string) (string, bool) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	ctx := m.rawConfig.Contexts[name]
	if ctx == nil {
		return "", false
	}
	target := m.rawConfig.Clusters[ctx.Cluster]
	if target == nil || target.Server == "" {
		return "", false
	}
	user := m.rawConfig.AuthInfos[ctx.AuthInfo]
	if ctx.AuthInfo != "" && user == nil {
		return "", false
	}
	parts := []any{name, ctx.Cluster, ctx.AuthInfo, ctx.LocationOfOrigin, target.LocationOfOrigin, target.Server, target.TLSServerName, target.InsecureSkipTLSVerify, target.CertificateAuthority, target.CertificateAuthorityData, authType(user)}
	if user != nil {
		parts = append(parts, user.LocationOfOrigin, user.Username, user.Impersonate, user.ImpersonateUID, user.ImpersonateGroups, user.ImpersonateUserExtra)
	}
	data, err := json.Marshal(parts)
	if err != nil {
		return "", false
	}
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:]), true
}
