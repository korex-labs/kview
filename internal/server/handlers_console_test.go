package server

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"github.com/korex-labs/kview/v5/internal/cluster"
	"io"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	_ "k8s.io/client-go/plugin/pkg/client/auth/oidc" // Exercise a registered provider without enabling new plugins in production.
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

// Only invoked as a client-go exec credential plugin by the synthetic fixture.
func TestConsoleCredentialHelper(t *testing.T) {
	if os.Getenv("KVIEW_TEST_EXEC") != "1" {
		return
	}
	if os.Getenv("KUBECONFIG") != os.Getenv("KVIEW_TEST_CONFIG") {
		os.Exit(2)
	}
	fmt.Print(`{"apiVersion":"client.authentication.k8s.io/v1","kind":"ExecCredential","status":{"token":"fixture-auth"}}`)
	os.Exit(0)
}

func TestConsoleHTTP(t *testing.T) {
	// A cached synthetic OIDC id-token. The plugin checks expiry without contacting an issuer.
	oidcToken := "e30." + base64.RawURLEncoding.EncodeToString([]byte(fmt.Sprintf(`{"exp":%d}`, time.Now().Add(time.Hour).Unix()))) + ".fixture"
	started := make(chan string, 2)
	stopped := make(chan string, 2)
	source := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" {
			t.Errorf("unexpected verb %s", r.Method)
		}
		credential := "fixture-auth"
		if r.URL.Path == "/api" || r.URL.Path == "/apis" || strings.HasPrefix(r.URL.Path, "/api/") {
			credential = oidcToken
		}
		if r.Header.Get("Authorization") != "Bearer "+credential {
			t.Error("missing cluster credential")
			http.Error(w, "unauthorized", 401)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		upstreamPath := r.URL.Path
		if credential == oidcToken {
			upstreamPath = "/c" + upstreamPath
		}
		p := strings.SplitN(strings.TrimPrefix(upstreamPath, "/"), "/", 2)
		if len(p) != 2 {
			http.NotFound(w, r)
			return
		}
		scope, path := strings.TrimSuffix(p[0], " prefix"), p[1]
		switch path {
		case "api":
			fmt.Fprint(w, `{"kind":"APIVersions","versions":["v1"]}`)
		case "apis":
			if scope != "b" {
				fmt.Fprint(w, `{"kind":"APIGroupList","groups":[]}`)
				return
			}
			fmt.Fprint(w, `{"kind":"APIGroupList","groups":[{"name":"garden.example","versions":[{"groupVersion":"garden.example/v1","version":"v1"}],"preferredVersion":{"groupVersion":"garden.example/v1","version":"v1"}}]}`)
		case "apis/garden.example/v1":
			fmt.Fprint(w, `{"kind":"APIResourceList","groupVersion":"garden.example/v1","resources":[{"name":"orchids","singularName":"orchid","shortNames":["orc"],"namespaced":true,"kind":"Orchid","verbs":["list","get"]},{"name":"orchids/proxy","kind":"Proxy","verbs":["get"]}]}`)
		case "apis/garden.example/v1/namespaces/ns/orchids":
			fmt.Fprint(w, `{"kind":"OrchidList","apiVersion":"garden.example/v1","items":[{"kind":"Orchid","apiVersion":"garden.example/v1","metadata":{"name":"iris","namespace":"ns"}}]}`)
		case "apis/garden.example/v1/namespaces/ns/orchids/iris":
			fmt.Fprint(w, `{"kind":"Orchid","apiVersion":"garden.example/v1","metadata":{"name":"iris","namespace":"ns"},"spec":{"color":"violet"}}`)
		case "apis/garden.example/v1/namespaces/ns/orchids/private":
			w.WriteHeader(403)
			fmt.Fprint(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","message":"forbidden by fixture RBAC","reason":"Forbidden","code":403}`)
		case "api/v1/namespaces/ns/events":
			fmt.Fprint(w, `{"kind":"EventList","apiVersion":"v1","items":[]}`)
		case "version":
			fmt.Fprint(w, `{"gitVersion":"v1.37.1","major":"1","minor":"37"}`)
		case "api/v1/namespaces/ns/pods/fixture/log":
			if r.URL.Query().Get("container") != "app" {
				t.Error("missing log container")
			}
			fmt.Fprintln(w, "fixture line")
			if r.URL.Query().Get("follow") == "true" {
				w.(http.Flusher).Flush()
				started <- scope
				<-r.Context().Done()
				stopped <- scope
			}
		case "api/v1":
			fmt.Fprint(w, `{"kind":"APIResourceList","groupVersion":"v1","resources":[{"name":"events","namespaced":true,"kind":"Event","verbs":["get","list","watch"]},{"name":"pods","singularName":"pod","namespaced":true,"kind":"Pod","verbs":["get","list","watch"]},{"name":"namespaces","singularName":"namespace","shortNames":["ns"],"kind":"Namespace","verbs":["get","list"]}]}`)
		case "api/v1/namespaces/ns/pods/fixture-sensitive":
			http.Redirect(w, r, "/private-redirect-target", http.StatusFound)
		case "api/v1/namespaces":
			fmt.Fprint(w, `{"kind":"NamespaceList","apiVersion":"v1","items":[{"apiVersion":"v1","kind":"Namespace","metadata":{"name":"fixture-namespace"}}]}`)
		case "api/v1/pods", "api/v1/namespaces/ns/pods", "api/v1/namespaces/override/pods":
			if r.URL.Query().Get("watch") == "true" {
				w.WriteHeader(200)
				w.(http.Flusher).Flush()
				started <- scope
				<-r.Context().Done()
				stopped <- scope
				return
			}
			ns := "ns"
			if strings.Contains(path, "/override/") {
				ns = "override"
			}
			fmt.Fprintf(w, `{"kind":"PodList","apiVersion":"v1","metadata":{"resourceVersion":"5"},"items":[{"apiVersion":"v1","kind":"Pod","metadata":{"name":%q,"namespace":%q,"resourceVersion":"5"}}]}`, scope+"-"+strings.ReplaceAll(path, "/", "-"), ns)
		default:
			t.Errorf("unexpected upstream %s", r.URL)
			http.NotFound(w, r)
		}
	}))
	defer source.Close()
	file := filepath.Join(t.TempDir(), "config")
	t.Setenv("HOME", t.TempDir())
	t.Setenv("KUBECONFIG", "")
	if err := os.Unsetenv("KUBECONFIG"); err != nil {
		t.Fatal(err)
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	ca := base64.StdEncoding.EncodeToString(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: source.Certificate().Raw}))
	cfg := fmt.Sprintf(`apiVersion: v1
kind: Config
clusters:
- name: a
  cluster: {server: "%[1]s/a%%20prefix/", certificate-authority-data: "%[2]s"}
- name: b
  cluster: {server: "%[1]s/b/", certificate-authority-data: "%[2]s"}
- name: c
  cluster: {server: "%[1]s/", certificate-authority-data: "%[2]s"}
contexts:
- name: c
  context: {cluster: c, user: cached-oidc}
- name: a
  context: {cluster: a, user: test}
- name: b
  context: {cluster: b, user: plugin}
- name: bad-provider
  context: {cluster: b, user: unavailable}
current-context: a
users:
- name: unavailable
  user: {auth-provider: {name: private-provider-name}}
- name: cached-oidc
  user:
    auth-provider:
      name: oidc
      config: {idp-issuer-url: "%[1]s/issuer", client-id: fixture, id-token: "%[5]s"}
- name: test
  user: {token: fixture-auth}
- name: plugin
  user:
    exec:
      command: %[3]q
      args: ["-test.run=^TestConsoleCredentialHelper$"]
      apiVersion: client.authentication.k8s.io/v1
      interactiveMode: Never
      env:
      - {name: KVIEW_TEST_EXEC, value: "1"}
      - {name: KVIEW_TEST_CONFIG, value: %[4]q}
`, source.URL, ca, exe, file, oidcToken)
	if err := os.WriteFile(file, []byte(cfg), 0600); err != nil {
		t.Fatal(err)
	}
	mgr, err := cluster.NewManagerWithLoggerAndConfig(discardLogger{}, file)
	if err != nil {
		t.Fatal(err)
	}
	s, _ := newTestServer(t)
	s.mgr, s.token, s.readOnly = mgr, "synthetic", true
	api := httptest.NewServer(s.Router())
	defer api.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	do := func(ctx context.Context, scope, line, token, query string) *http.Response {
		t.Helper()
		body, _ := json.Marshal(map[string]string{"line": line, "namespace": "ns"})
		r, _ := http.NewRequestWithContext(ctx, "POST", api.URL+"/api/console/run"+query, strings.NewReader(string(body)))
		r.Header.Set("X-Kview-Context", scope)
		if token != "" {
			r.Header.Set("Authorization", "Bearer "+token)
		}
		res, err := api.Client().Do(r)
		if err != nil {
			t.Fatal(err)
		}
		return res
	}
	for _, tc := range []struct {
		scope, token, query string
		status              int
	}{{"a", "", "", 401}, {"a", "", "?token=synthetic", 401}, {"", "synthetic", "", 400}, {"unknown", "synthetic", "", 404}} {
		res := do(ctx, tc.scope, "k get pods", tc.token, tc.query)
		res.Body.Close()
		if res.StatusCode != tc.status {
			t.Fatalf("got %d want %d", res.StatusCode, tc.status)
		}
	}
	check := func(scope, line, want string, code int) {
		t.Helper()
		res := do(ctx, scope, line, "synthetic", "")
		defer res.Body.Close()
		if res.StatusCode != 200 || res.Header.Get("Content-Type") != "application/x-ndjson" {
			t.Fatal(res.Status)
		}
		data, err := io.ReadAll(res.Body)
		if err != nil || !strings.Contains(string(data), want) || !strings.HasSuffix(string(data), fmt.Sprintf("{\"type\":\"exit\",\"code\":%d}\n", code)) {
			t.Fatalf("%s: %s (%v)", line, data, err)
		}
	}
	for _, scope := range []string{"a", "b", "c"} {
		c, _, err := mgr.GetClientsForContext(ctx, scope)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = c.Clientset.CoreV1().Namespaces().List(ctx, metav1.ListOptions{}); err != nil {
			t.Fatal(err)
		}
		for _, cmd := range []struct{ line, want string }{{"kubectl get pods", scope + "-api-v1-namespaces-ns-pods"}, {"k get ns", "fixture-namespace"}} {
			t.Run(scope+"/"+cmd.line, func(t *testing.T) {
				res := do(ctx, scope, cmd.line, "synthetic", "")
				defer res.Body.Close()
				data, err := io.ReadAll(res.Body)
				if err != nil || !strings.Contains(string(data), cmd.want) || !strings.HasSuffix(string(data), "{\"type\":\"exit\",\"code\":0}\n") {
					t.Fatalf("%s: %s (%v)", cmd.line, data, err)
				}
			})
		}
	}
	for _, line := range []string{"k get", "k get pods --context a", "k get --raw=/api", "k get -f https://example.invalid", "k get pods --subresource=proxy", "k get pods -o jsonpath-file=/etc/passwd", "k delete pods", "k plugin"} {
		check("b", line, `"type":"stderr"`, 1)
	}
	check("a", "k get pods fixture-sensitive", `"text":"console request outside read scope: redirect blocked; configure the final API server URL\n"`, 1)
	check("bad-provider", "k get ns", `"text":"cannot initialize cluster client: check the selected context's TLS settings and credential provider\n"`, 1)
	check("b", "k get --help", "Watch", 0)
	check("a", "kubectl get pods -A -o name", "pod/a-api-v1-pods", 0)
	check("b", "k get pods -n override -o name", "pod/b-api-v1-namespaces-override-pods", 0)
	wait := func(ch chan string, want string) {
		t.Helper()
		select {
		case got := <-ch:
			if got != want {
				t.Fatalf("got %s want %s", got, want)
			}
		case <-ctx.Done():
			t.Fatalf("timeout waiting for %s", want)
		}
	}
	watch := func(scope string) context.CancelFunc {
		t.Helper()
		c, stop := context.WithCancel(ctx)
		res := do(c, scope, "k get pods -w -o name", "synthetic", "")
		t.Cleanup(func() { stop(); res.Body.Close() })
		scan := bufio.NewScanner(res.Body)
		if !scan.Scan() || !strings.Contains(scan.Text(), "pod/"+scope+"-api-v1-namespaces-ns-pods") {
			t.Fatalf("initial watch: %s", scan.Text())
		}
		wait(started, scope)
		return stop
	}
	for _, tc := range []struct{ line, want string }{{"k api-resources --api-group garden.example -o name", "orchids.garden.example"}, {"k api-versions", "garden.example/v1"}, {"k events", "No events found"}, {"k version", "v1.37.1"}, {"k list pods,orchids.garden.example -o name", "orchid.garden.example/iris"}, {"k describe orc/iris", "violet"}, {"k logs fixture -c app --tail=2", "fixture line"}} {
		check("b", tc.line, tc.want, 0)
	}
	check("b", "k get orchids.garden.example private", "forbidden by fixture RBAC", 1)
	for _, tc := range []struct {
		scope, query string
		status       int
	}{{"b", "", 200}, {"a", "", 200}, {"", "", 400}, {"b", "?namespace=ns", 400}, {"unknown", "", 404}} {
		req, _ := http.NewRequestWithContext(ctx, "GET", api.URL+"/api/console/resources"+tc.query, nil)
		req.Header.Set("Authorization", "Bearer synthetic")
		req.Header.Set("X-Kview-Context", tc.scope)
		res, err := api.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		data, err := io.ReadAll(res.Body)
		res.Body.Close()
		if err != nil || res.StatusCode != tc.status {
			t.Fatalf("resources %s: %s %s", tc.scope, res.Status, data)
		}
		if tc.status == 200 {
			var result struct{ Resources []string }
			if json.Unmarshal(data, &result) != nil || !slices.Contains(result.Resources, "pods") || slices.Contains(result.Resources, "orchids.garden.example") != (tc.scope == "b") || slices.Contains(result.Resources, "orc") != (tc.scope == "b") || strings.Contains(string(data), "proxy") {
				t.Fatal(string(data))
			}
		}
	}
	logCtx, stopLogs := context.WithCancel(ctx)
	defer stopLogs()
	res := do(logCtx, "b", "k log -f pod/fixture app", "synthetic", "")
	defer res.Body.Close()
	scanner := bufio.NewScanner(res.Body)
	if !scanner.Scan() || !strings.Contains(scanner.Text(), "fixture line") {
		t.Fatal("missing live log output", scanner.Text())
	}
	wait(started, "b")
	stopLogs()
	wait(stopped, "b")
	a := watch("a")
	b := watch("b")
	b()
	wait(stopped, "b")
	a()
	wait(stopped, "a")
	if mgr.ActiveContext() != "a" {
		t.Fatal("active context changed")
	}
}
