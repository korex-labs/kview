package console

import (
	"context"
	"io"
	"k8s.io/apimachinery/pkg/util/validation"
	"k8s.io/client-go/rest"
	"net/http"
	"net/url"

	"strings"
	"sync/atomic"
	"unicode"
)

// Values are fixed messages only: net/http wraps transport errors with a URL.
type scopeError string

func (e scopeError) Error() string { return "console request outside read scope: " + string(e) }

const (
	discoveryLimit scopeError = "discovery request budget exceeded"
	invalidServer  scopeError = "check the selected context's API server URL"
	invalidPrefix  scopeError = "use a canonical API server path prefix"
	wrongOrigin    scopeError = "request does not match the selected API server"
	wrongMethod    scopeError = "only GET requests are permitted"
	wrongPath      scopeError = "use a supported resource without a subresource"
	wrongQuery     scopeError = "use only supported list or watch options"
	redirectDenied scopeError = "redirect blocked; configure the final API server URL"
)

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

type scopedBody struct {
	io.ReadCloser
	release func()
}

func (b scopedBody) Close() error { defer b.release(); return b.ReadCloser.Close() }

// Kubectl may flatten wrapped transport errors into strings. Keep the first
// denial per command so the console never prints the URL from such an error.
type requestScope struct {
	reason            atomic.Pointer[scopeError]
	routes            map[string]bool // group/version/resource -> namespaced, immutable after discovery
	command           string
	logPod            string
	logDeployment     string
	namePath          string
	discoveryRequests atomic.Int32
	namespace         string
	allNamespaces     bool
}

func (s *requestScope) deny(reason scopeError) error {
	s.reason.CompareAndSwap(nil, &reason)
	return reason
}

// Pin discovery, lists and watches alike. REST clients can use background
// contexts internally; retain their deadlines AND the owning HTTP lifetime.
func (s *requestScope) pin(owner context.Context, config *rest.Config) (*rest.Config, error) {
	cfg := rest.CopyConfig(config)
	base, _, err := rest.DefaultServerUrlFor(cfg)
	if cfg.Host == "" || err != nil || (base.Scheme != "http" && base.Scheme != "https") || base.Host == "" || base.User != nil || base.RawQuery != "" || base.Fragment != "" || base.ForceQuery {
		return nil, invalidServer
	}
	// Only the trusted prefix may need URL escaping. Never decode encoded
	// separators or normalize traversal into a different server path.
	if base.RawPath != "" && base.EscapedPath() != (&url.URL{Path: base.Path}).EscapedPath() {
		return nil, invalidPrefix
	}
	for _, part := range strings.Split(base.Path, "/") {
		if part == "." || part == ".." || strings.ContainsAny(part, `%\`) || strings.IndexFunc(part, unicode.IsControl) >= 0 {
			return nil, invalidPrefix
		}
	}
	if strings.Contains(base.Path, "//") {
		return nil, invalidPrefix
	}
	prefix := strings.TrimSuffix(base.EscapedPath(), "/") + "/"
	cfg.Wrap(func(next http.RoundTripper) http.RoundTripper {
		return roundTrip(func(r *http.Request) (*http.Response, error) {
			if r.Method != http.MethodGet {
				return nil, s.deny(wrongMethod)
			}
			if r.URL.Host != base.Host || r.URL.Scheme != base.Scheme || r.URL.User != nil {
				return nil, s.deny(wrongOrigin)
			}
			p, ok := strings.CutPrefix(r.URL.EscapedPath(), prefix)
			if !ok {
				return nil, s.deny(invalidPrefix)
			}
			isLog := s.logPath(p)
			if (s.command == "resources" || s.command == "names") && s.discoveryRequests.Add(1) > 256 {
				return nil, s.deny(discoveryLimit)
			}
			inspection := s.isInspection()
			if inspection {
				if reason := s.checkInspection(r, p); reason != "" {
					return nil, s.deny(reason)
				}
			}
			if !inspection && !isLog && !s.allowedPath(p) {
				return nil, s.deny(wrongPath)
			}
			q, err := url.ParseQuery(r.URL.RawQuery)
			if err != nil {
				return nil, s.deny(wrongQuery)
			}
			for k := range q {
				if isLog {
					switch k {
					case "container", "follow", "previous", "sinceSeconds", "sinceTime", "tailLines", "limitBytes", "timestamps", "timeout":
						continue
					}
					return nil, s.deny(wrongQuery)
				}
				switch k {
				case "timeout", "timeoutSeconds", "resourceVersion", "watch", "allowWatchBookmarks", "limit", "continue", "fieldSelector", "labelSelector", "resourceVersionMatch", "sendInitialEvents":
				default:
					return nil, s.deny(wrongQuery)
				}
			}
			if err := owner.Err(); err != nil {
				return nil, err
			}
			ctx, cancel := context.WithCancel(r.Context())
			stop := context.AfterFunc(owner, cancel)
			release := func() { stop(); cancel() }
			resp, err := next.RoundTrip(r.Clone(ctx))
			if err != nil {
				release()
				return nil, err
			}
			if resp.StatusCode >= 300 && resp.StatusCode < 400 {
				_ = resp.Body.Close()
				release()
				return nil, s.deny(redirectDenied)
			}
			if inspection || s.command == "resources" || s.command == "names" || s.logDeployment != "" {
				resp.Body = http.MaxBytesReader(nil, resp.Body, 4<<20)
			}
			resp.Body = scopedBody{resp.Body, release}
			return resp, nil
		})
	})
	return cfg, nil
}

func validPart(s string) bool { return len(validation.IsDNS1123Subdomain(s)) == 0 }

func (s *requestScope) logPath(path string) bool {
	p := strings.Split(path, "/")
	return s.command == "logs" && len(p) == 7 && p[0] == "api" && p[1] == "v1" && p[2] == "namespaces" && p[3] == s.namespace && validPart(p[3]) && p[4] == "pods" && p[5] == s.logPod && validPart(p[5]) && p[6] == "log"
}

func (s *requestScope) allowedPath(path string) bool {
	if s.command == "names" && s.namePath != "" {
		return path == s.namePath
	}
	if s.command == "logs" && s.logDeployment != "" {
		ns := "namespaces/" + s.namespace + "/"
		return path == "apis/apps/v1/"+ns+"deployments/"+s.logDeployment || path == "apis/apps/v1/"+ns+"replicasets" || path == "api/v1/"+ns+"pods"
	}
	if path == "version" {
		return s.command == "version"
	}
	parts := strings.Split(path, "/")
	for _, p := range parts {
		if !validPart(p) {
			return false
		}
	}
	n := 2
	switch parts[0] {
	case "api":
		if len(parts) > 1 && parts[1] != "v1" {
			return false
		}
	case "apis":
		n = 3
	default:
		return false
	}
	if len(parts) <= n {
		return true
	}
	tail := parts[n:]
	namespaced := len(tail) >= 3 && tail[0] == "namespaces"
	if namespaced {
		if tail[1] != s.namespace && !s.allNamespaces {
			return false
		}
		tail = tail[2:]
	}
	if len(tail) > 2 {
		return false
	}
	key := strings.Join(parts[:n], "/") + "/" + tail[0]
	switch s.command {
	case "get", "describe":
	case "events":
		if key != "api/v1/events" {
			return false
		}
	default:
		return false
	}
	ns, ok := s.routes[key]
	return ok && (ns == namespaced || ns && !namespaced && len(tail) == 1 && s.allNamespaces)
}
