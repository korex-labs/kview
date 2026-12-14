package cluster

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"time"

	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/clientcmd/api"
)

// Details is an allowlist, not a serialized kubeconfig or REST client.
type Details struct {
	Context   string `json:"context"`
	Cluster   string `json:"cluster"`
	User      string `json:"user"`
	Namespace string `json:"namespace"`
	Endpoint  string `json:"endpoint"`
	AuthType  string `json:"authType"`
	Status    string `json:"status"`
	Version   string `json:"version"`
	CheckedAt string `json:"checkedAt"`
}

func authType(a *api.AuthInfo) string {
	switch {
	case a == nil:
		return "anonymous"
	case a.Exec != nil:
		return "exec"
	case a.AuthProvider != nil:
		return "auth-provider"
	case a.ClientCertificate != "" || len(a.ClientCertificateData) != 0:
		return "client-certificate"
	case a.Token != "" || a.TokenFile != "":
		return "token"
	case a.Username != "" || a.Password != "":
		return "basic"
	default:
		return "anonymous"
	}
}

func (m *Manager) Details(ctx context.Context, name string) (Details, error) {
	m.mu.RLock()
	c := m.rawConfig.Contexts[name]
	if name == "" || c == nil {
		m.mu.RUnlock()
		return Details{}, ErrUnknownContext
	}
	d := Details{Context: name, Cluster: c.Cluster, User: c.AuthInfo, Namespace: c.Namespace, AuthType: authType(m.rawConfig.AuthInfos[c.AuthInfo]), Status: "unknown"}
	var server string
	if target := m.rawConfig.Clusters[c.Cluster]; target != nil {
		server = target.Server
	}
	m.mu.RUnlock()

	u, err := url.Parse(server)
	if err == nil && (u.Scheme == "https" || u.Scheme == "http") && u.Hostname() != "" {
		d.Endpoint = u.Scheme + "://" + u.Host
		// Plugins may run subprocesses or refresh credentials outside the request deadline.
		if d.AuthType != "exec" && d.AuthType != "auth-provider" {
			u.User, u.RawQuery, u.Fragment, u.ForceQuery = nil, "", "", false
			d.Status, d.Version = m.probeVersion(ctx, name, u.JoinPath("version").String())
		}
	}
	d.CheckedAt = time.Now().UTC().Format(time.RFC3339)
	return d, nil
}

var gitVersionPattern = regexp.MustCompile(`^v[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.+-]+)?$`)

func (m *Manager) probeVersion(parent context.Context, name, endpoint string) (string, string) {
	ctx, cancel := context.WithTimeout(parent, 3*time.Second)
	defer cancel()
	cfg, err := m.RESTConfigForContext(name)
	if err != nil {
		return "unknown", ""
	}
	transport, err := rest.TransportFor(cfg)
	if err != nil {
		return "unknown", ""
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return "unknown", ""
	}
	// Use a single round trip: never follow redirects or forward credentials to a new target.
	resp, err := transport.RoundTrip(req)
	if err != nil {
		return "unavailable", ""
	}
	defer func() { _ = resp.Body.Close() }()
	switch resp.StatusCode {
	case http.StatusUnauthorized, http.StatusForbidden:
		return "forbidden", ""
	case http.StatusOK:
		const limit = 16 << 10
		body, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
		if err != nil {
			return "unavailable", ""
		}
		var info struct {
			GitVersion string `json:"gitVersion"`
		}
		if len(body) <= limit && json.Unmarshal(body, &info) == nil && len(info.GitVersion) <= 128 && gitVersionPattern.MatchString(info.GitVersion) {
			return "reachable", info.GitVersion
		}
		return "unknown", ""
	default:
		return "unavailable", ""
	}
}
