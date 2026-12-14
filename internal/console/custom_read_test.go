package console

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"k8s.io/client-go/rest"
)

func TestCustomRead(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" {
			t.Error(r.Method)
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/selected/api":
			_, _ = fmt.Fprint(w, `{"kind":"APIVersions","versions":["v1"]}`)
		case "/selected/api/v1":
			_, _ = fmt.Fprint(w, `{"kind":"APIResourceList","groupVersion":"v1","resources":[{"name":"namespaces","kind":"Namespace","namespaced":false,"verbs":["get","list"]},{"name":"pods","kind":"Pod","namespaced":true,"verbs":["get","list"]}]}`)
			// cli-runtime checks namespace existence on a named 404.
		case "/selected/api/v1/namespaces/ns":
			_, _ = fmt.Fprint(w, `{"apiVersion":"v1","kind":"Namespace","metadata":{"name":"ns"}}`)
		case "/selected/apis":
			_, _ = fmt.Fprint(w, `{"kind":"APIGroupList","groups":[{"name":"garden.example","versions":[{"groupVersion":"garden.example/v1","version":"v1"},{"groupVersion":"garden.example/v2","version":"v2"}],"preferredVersion":{"groupVersion":"garden.example/v1","version":"v1"}}]}`)
		case "/selected/apis/garden.example/v1", "/selected/apis/garden.example/v2":
			_, _ = fmt.Fprintf(w, `{"kind":"APIResourceList","groupVersion":%q,"resources":[{"name":"orchids","singularName":"orchid","namespaced":true,"kind":"Orchid","verbs":["get","list"]}]}`, strings.TrimPrefix(r.URL.Path, "/selected/apis/"))
		case "/selected/openapi/v3/apis/garden.example/v2":
			_, _ = fmt.Fprint(w, `{"components":{"schemas":{"Orchid":{"x-kubernetes-group-version-kind":[{"group":"garden.example","version":"v2","kind":"Orchid"}],"properties":{"status":{"description":"Second version","type":"object"}}}}}}`)
		case "/selected/apis/garden.example/v1/namespaces/ns/orchids/x":
			_, _ = fmt.Fprint(w, `{"apiVersion":"garden.example/v1","kind":"Orchid","metadata":{"name":"x","namespace":"ns","labels":{"color":"purple"}},"status":{"phase":"Bloom"}}`)
		case "/selected/apis/garden.example/v1/namespaces/ns/orchids/absent":
			w.WriteHeader(404)
			_, _ = fmt.Fprint(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"NotFound","code":404}`)
		case "/selected/apis/garden.example/v1/namespaces/ns/orchids/private":
			w.WriteHeader(403)
			_, _ = fmt.Fprint(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Forbidden","code":403,"message":"denied"}`)
		default:
			t.Error(r.URL)
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	cfg := &rest.Config{Host: srv.URL + "/selected", QPS: 100, Burst: 50}
	for _, tc := range []struct {
		line, want string
		fail       bool
	}{
		{"explain orchids.status --api-version=garden.example/v2", "Second version", false},
		{"explain orchids.status --api-version=garden.example/v3", "", true},
		{"get orchids.garden.example/x --show-labels -L color --show-kind", "color=purple", false},
		{"get orchids.garden.example/absent --ignore-not-found", "", false},
		{"get orchids.garden.example/private --ignore-not-found", "", true},
		{"describe orchids.garden.example/x --show-events=false", "phase: Bloom", false},
		{"wait orchids.garden.example/x --timeout=0 --for=jsonpath={.status.phase}=Bloom", "condition met", false},
		{"wait orchids.garden.example/x --timeout=0 --for=jsonpath=.status.phase=bloom", "", true},
		{"wait orchids.garden.example/x --timeout=0 --for=jsonpath=.status.missing", "", true},
		{"wait orchids.garden.example/x --timeout=0 --for=jsonpath=.status=Bloom", "", true},
	} {
		out, err := runObserve(t.Context(), cfg, tc.line)
		if (err != nil) != tc.fail || !strings.Contains(out, tc.want) || strings.Contains(out, "Diagnostics:") {
			t.Errorf("%s: %q %v", tc.line, out, err)
		}
	}
}
