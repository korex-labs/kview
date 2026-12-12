package console

import (
	"context"
	"io"
	"k8s.io/client-go/rest"
	"net/http"
	"strings"
	"testing"
)

func TestConsoleTransport(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	const base = "https://synthetic.invalid/cluster-a"
	calls := 0
	redirect := false
	var scope requestScope
	cfg, err := scope.pin(ctx, &rest.Config{Host: base, Transport: roundTrip(func(r *http.Request) (*http.Response, error) {
		calls++
		res := &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader("")), Header: make(http.Header)}
		if redirect {
			res.StatusCode = 302
			res.Header.Set("Location", base+"/api/v1/pods")
		}
		return res, nil
	})})
	if err != nil {
		t.Fatal(err)
	}
	client, err := rest.HTTPClientFor(cfg)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ method, url string }{{"POST", base + "/api/v1/pods"}, {"DELETE", base + "/api/v1/pods/p"}, {"GET", "https://other.invalid/cluster-a/api/v1/pods"}, {"GET", "https://synthetic.invalid/cluster-b/api/v1/pods"}, {"GET", base + "/api/v1/nodes/n/proxy"}, {"GET", base + "/api/v1/proxy/nodes"}, {"GET", base + "/api/v1/namespaces/ns/pods/p/log"}, {"GET", base + "/api/v1/namespaces/ns/status"}, {"GET", base + "/api/v1/namespaces/ns/finalize"}, {"GET", base + "/api/v1/namespaces/ns/services/s/proxy"}, {"GET", base + "/../cluster-b/api/v1/pods"}, {"GET", base + "/api/v1/pods%2fp"}, {"GET", base + "/metrics"}, {"GET", base + "/api/v1/pods?command=id"}} {
		r, _ := http.NewRequest(tc.method, tc.url, nil)
		if _, err := client.Do(r); err == nil {
			t.Fatalf("allowed %v", tc)
		}
	}
	if calls != 0 {
		t.Fatal("blocked request reached upstream")
	}
	scope.routes = map[string]bool{"api/v1/pods": true}
	scope.command = "get"
	scope.allNamespaces = true
	redirect = true
	if _, err := client.Get(base + "/api/v1/pods"); err == nil || calls != 1 {
		t.Fatal("redirect escaped scope")
	}
	cancel()
	if _, err := client.Get(base + "/api"); err == nil || calls != 1 {
		t.Fatal("called upstream after abort")
	}
}
