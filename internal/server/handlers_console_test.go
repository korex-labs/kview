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

func TestConsoleOutputBoundaries(t *testing.T) {
	var output strings.Builder
	writer := consoleOutput{kind: "stderr", emit: func(frame any) error {
		raw, err := json.Marshal(frame)
		if err != nil {
			t.Fatal(err)
		}
		if len(raw) >= 1<<20 {
			t.Fatalf("oversized frame: %d bytes", len(raw))
		}
		var event struct{ Type, Text string }
		if err := json.Unmarshal(raw, &event); err != nil || event.Type != "stderr" {
			t.Fatalf("invalid frame: %v", err)
		}
		output.WriteString(event.Text)
		return nil
	}}
	text := strings.Repeat("\x00", consoleChunk-1) + "🌿🌿"
	for _, piece := range []string{text[:consoleChunk+2], text[consoleChunk+2:], "\xe7"} {
		if n, err := writer.Write([]byte(piece)); err != nil || n != len(piece) {
			t.Fatalf("write = %d, %v", n, err)
		}
	}
	if err := writer.finish(); err != nil || output.String() != text+"�" {
		t.Fatal("incorrect reassembly")
	}
	calls := 0
	writer = consoleOutput{emit: func(any) error {
		calls++
		if calls == 2 {
			return context.Canceled
		}
		return nil
	}}
	if n, err := writer.Write([]byte(text)); n != consoleChunk || err != context.Canceled || calls != 2 {
		t.Fatalf("partial write = %d, %v (%d frames)", n, err, calls)
	}
}

func TestConsoleHTTP(t *testing.T) {
	// A cached synthetic OIDC id-token. The plugin checks expiry without contacting an issuer.
	oidcToken := "e30." + base64.RawURLEncoding.EncodeToString([]byte(fmt.Sprintf(`{"exp":%d}`, time.Now().Add(time.Hour).Unix()))) + ".fixture"
	payload := strings.Repeat("界🌿<&\"\n", 5000)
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
			http.Error(w, "unauthorized", http.StatusUnauthorized)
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
		scope, path := strings.TrimSuffix(p[0], " Prefix"), p[1]
		switch path {
		case "api":
			_, _ = fmt.Fprint(w, `{"kind":"APIVersions","versions":["v1"]}`)
		case "apis":
			if scope != "b" {
				_, _ = fmt.Fprint(w, `{"kind":"APIGroupList","groups":[]}`)
				return
			}
			_, _ = fmt.Fprint(w, `{"kind":"APIGroupList","groups":[{"name":"garden.example","versions":[{"groupVersion":"garden.example/v1","version":"v1"}],"preferredVersion":{"groupVersion":"garden.example/v1","version":"v1"}}]}`)
		case "apis/garden.example/v1":
			_, _ = fmt.Fprint(w, `{"kind":"APIResourceList","groupVersion":"garden.example/v1","resources":[{"name":"orchids","singularName":"orchid","shortNames":["orc"],"namespaced":true,"kind":"Orchid","verbs":["list","get"]},{"name":"orchids/proxy","kind":"Proxy","verbs":["get"]}]}`)
		case "apis/garden.example/v1/namespaces/ns/orchids":
			_, _ = fmt.Fprint(w, `{"kind":"OrchidList","apiVersion":"garden.example/v1","items":[{"kind":"Orchid","apiVersion":"garden.example/v1","metadata":{"name":"iris","namespace":"ns"}}]}`)
		case "apis/garden.example/v1/namespaces/ns/orchids/iris":
			_, _ = fmt.Fprint(w, `{"kind":"Orchid","apiVersion":"garden.example/v1","metadata":{"name":"iris","namespace":"ns"},"spec":{"color":"violet"}}`)
		case "apis/garden.example/v1/namespaces/ns/orchids/private":
			w.WriteHeader(403)
			_, _ = fmt.Fprint(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","message":"forbidden by fixture RBAC","reason":"Forbidden","code":403}`)
		case "api/v1/namespaces/ns/secrets":
			if scope == "b" && r.URL.RawQuery == "labelSelector=name%3Dapp%2Cowner%3Dhelm" {
				w.WriteHeader(http.StatusForbidden)
				_, _ = fmt.Fprint(w, `{"kind":"Status","apiVersion":"v1","reason":"Forbidden","code":403,"message":"private fixture detail"}`)
				return
			}
			if r.URL.RawQuery != "labelSelector=owner%3Dhelm&limit=100" || r.Header.Get("Accept") != "application/json;as=PartialObjectMetadataList;g=meta.k8s.io;v=v1" {
				t.Error("unexpected Helm selector")
			}
			_, _ = fmt.Fprint(w, `{"kind":"PartialObjectMetadataList","apiVersion":"meta.k8s.io/v1","items":[]}`)
		case "api/v1/namespaces/ns/events":
			_, _ = fmt.Fprint(w, `{"kind":"EventList","apiVersion":"v1","items":[]}`)
		case "version":
			_, _ = fmt.Fprint(w, `{"gitVersion":"v1.37.1","major":"1","minor":"37"}`)
		case "apis/apps/v1/namespaces/ns/deployments/web":
			_, _ = fmt.Fprint(w, `{"kind":"Deployment","apiVersion":"apps/v1","metadata":{"namespace":"ns","name":"web","uid":"d"},"spec":{"selector":{"matchLabels":{"app":"web"}}}}`)
		case "apis/apps/v1/namespaces/ns/replicasets":
			if r.URL.Query().Get("labelSelector") != "app=web" {
				t.Error("missing deployment selector")
			}
			_, _ = fmt.Fprint(w, `{"kind":"ReplicaSetList","apiVersion":"apps/v1","items":[{"metadata":{"namespace":"ns","name":"current","uid":"rs","ownerReferences":[{"controller":true,"kind":"Deployment","name":"web","uid":"d"}]}},{"metadata":{"namespace":"ns","name":"foreign","uid":"other","ownerReferences":[{"controller":true,"kind":"Deployment","name":"web","uid":"replaced"}]}}]}`)
		case "api/v1/namespaces/ns/pods/fixture/log":
			if r.URL.Query().Get("container") != "app" {
				t.Error("missing log container")
			}
			_, _ = fmt.Fprintln(w, "fixture line")
			if r.URL.Query().Get("follow") == "true" {
				w.(http.Flusher).Flush()
				started <- scope
				<-r.Context().Done()
				stopped <- scope
			}
		case "api/v1":
			_, _ = fmt.Fprint(w, `{"kind":"APIResourceList","groupVersion":"v1","resources":[{"name":"events","namespaced":true,"kind":"Event","verbs":["get","list","watch"]},{"name":"pods","singularName":"pod","namespaced":true,"kind":"Pod","verbs":["get","list","watch"]},{"name":"namespaces","singularName":"namespace","shortNames":["ns"],"kind":"Namespace","verbs":["get","list"]}]}`)
		case "api/v1/namespaces/ns/pods/fixture-sensitive":
			http.Redirect(w, r, "/private-redirect-target", http.StatusFound)
		case "api/v1/namespaces":
			_, _ = fmt.Fprint(w, `{"kind":"NamespaceList","apiVersion":"v1","items":[{"apiVersion":"v1","kind":"Namespace","metadata":{"name":"fixture-namespace"}}]}`)
		case "api/v1/pods", "api/v1/namespaces/ns/pods", "api/v1/namespaces/override/pods":
			if strings.Contains(r.Header.Get("Accept"), "PartialObjectMetadataList") {
				if scope != "b" || path != "api/v1/namespaces/override/pods" || r.URL.Query().Get("limit") != "100" || r.URL.Query().Has("continue") {
					t.Errorf("unexpected completion request %s", r.URL)
				}
				_, _ = fmt.Fprint(w, `{"kind":"PartialObjectMetadataList","apiVersion":"meta.k8s.io/v1","metadata":{"continue":"unused"},"items":[{"metadata":{"name":"wanted","namespace":"override"}},{"metadata":{"name":"other","namespace":"ns"}}]}`)
				return
			}
			if r.URL.Query().Get("labelSelector") == "fixture=large" {
				_, _ = fmt.Fprint(w, `{"kind":"PodList","apiVersion":"v1","items":[`)
				for i := range 24 {
					if i != 0 {
						_, _ = fmt.Fprint(w, ",")
					}
					_, _ = fmt.Fprintf(w, `{"apiVersion":"v1","kind":"Pod","metadata":{"name":"pod-%d","namespace":"ns","annotations":{"fixture":%q}}}`, i, payload)
				}
				_, _ = fmt.Fprint(w, `]}`)
				return
			}
			if r.URL.Query().Get("labelSelector") == "app=web" {
				_, _ = fmt.Fprint(w, `{"kind":"PodList","apiVersion":"v1","items":[`)
				for i, v := range [][]string{{"aaa", "foreign", "other", "Running"}, {"bbb", "current", "rs", "Pending"}, {"zzz", "current", "rs", "Running"}, {"fixture", "current", "rs", "Running"}} {
					if i > 0 {
						_, _ = fmt.Fprint(w, ",")
					}
					_, _ = fmt.Fprintf(w, `{"metadata":{"namespace":"ns","name":%q,"ownerReferences":[{"kind":"ReplicaSet","controller":true,"name":%q,"uid":%q}]},"status":{"phase":%q}}`, v[0], v[1], v[2], v[3])
				}
				_, _ = fmt.Fprint(w, `]}`)
				return
			}
			if r.URL.Query().Get("labelSelector") == "app=test" && r.URL.Query().Get("fieldSelector") == "status.phase=Running" {
				_, _ = fmt.Fprint(w, `{"kind":"PodList","apiVersion":"v1","items":[{"apiVersion":"v1","kind":"Pod","metadata":{"name":"filtered","namespace":"ns"}}]}`)
				return
			}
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
			_, _ = fmt.Fprintf(w, `{"kind":"PodList","apiVersion":"v1","metadata":{"resourceVersion":"5"},"items":[{"apiVersion":"v1","kind":"Pod","metadata":{"name":%q,"namespace":%q,"resourceVersion":"5"}}]}`, scope+"-"+strings.ReplaceAll(path, "/", "-"), ns)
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
  cluster: {server: "%[1]s/a%%20Prefix/", certificate-authority-data: "%[2]s"}
- name: b
  cluster: {server: "%[1]s/b/", certificate-authority-data: "%[2]s"}
- name: c
  cluster: {server: "%[1]s", certificate-authority-data: "%[2]s"}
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
	// Neither the console nor the ordinary clients below may follow a later server edit.
	replacement := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Errorf("request reached replacement API: %s", r.URL.Path)
		http.NotFound(w, r)
	}))
	defer replacement.Close()
	changed := strings.ReplaceAll(cfg, `server: "`+source.URL, `server: "`+replacement.URL)
	if err := os.WriteFile(file, []byte(changed), 0600); err != nil {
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
		_ = res.Body.Close()
		if res.StatusCode != tc.status {
			t.Fatalf("got %d want %d", res.StatusCode, tc.status)
		}
	}
	t.Run("command byte boundaries", func(t *testing.T) {
		for _, exact := range []string{strings.Repeat("<", 8192), strings.Repeat("🌿", 2048)} {
			for extra, want := range map[string]int{"": 200, "x": 413} {
				res := do(ctx, "a", exact+extra, "synthetic", "")
				_ = res.Body.Close()
				if res.StatusCode != want {
					t.Fatalf("%d decoded bytes: got %d want %d", len(exact+extra), res.StatusCode, want)
				}
			}
		}
	})
	t.Run("large PodList", func(t *testing.T) {
		res := do(ctx, "a", "k get pods -l fixture=large -o json", "synthetic", "")
		defer func() { _ = res.Body.Close() }()
		lines := bufio.NewScanner(res.Body)
		lines.Buffer(nil, 1<<20)
		var out strings.Builder
		exited := false
		for lines.Scan() {
			var frame struct {
				Type, Text string
				Code       *int
			}
			if err := json.Unmarshal(lines.Bytes(), &frame); err != nil {
				t.Fatal(err)
			}
			if exited {
				t.Fatal("frame after exit")
			}
			switch frame.Type {
			case "stdout":
				out.WriteString(frame.Text)
			case "exit":
				if frame.Code == nil || *frame.Code != 0 {
					t.Fatal("unsuccessful exit")
				}
				exited = true
			default:
				t.Fatalf("unexpected %s frame", frame.Type)
			}
		}
		if err := lines.Err(); err != nil {
			t.Fatal(err)
		}
		var list struct {
			Items []struct{ Metadata metav1.ObjectMeta }
		}
		if !exited || out.Len() <= 1<<20 {
			t.Fatal("incomplete stream")
		}
		if err := json.Unmarshal([]byte(out.String()), &list); err != nil {
			t.Fatal(err)
		}
		if len(list.Items) != 24 {
			t.Fatal("missing pods")
		}
		for i, pod := range list.Items {
			if pod.Metadata.Name != fmt.Sprintf("pod-%d", i) || pod.Metadata.Annotations["fixture"] != payload {
				t.Fatalf("corrupt pod %d", i)
			}
		}
	})
	check := func(scope, line, want string, code int) {
		t.Helper()
		res := do(ctx, scope, line, "synthetic", "")
		defer func() { _ = res.Body.Close() }()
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
		check(scope, "helm list", `"text":"[]\n"`, 0)
		check(scope, "h list", `"text":"[]\n"`, 0)
		for _, cmd := range []struct{ line, want string }{{"kubectl get pods", scope + "-api-v1-namespaces-ns-pods"}, {"k get ns", "fixture-namespace"}} {
			t.Run(scope+"/"+cmd.line, func(t *testing.T) {
				res := do(ctx, scope, cmd.line, "synthetic", "")
				defer func() { _ = res.Body.Close() }()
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
	check("b", "h status app", `"text":"forbidden: cannot list release Secrets in selected namespace\n"`, 1)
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
		t.Cleanup(func() { stop(); _ = res.Body.Close() })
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
		_ = res.Body.Close()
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
	for _, v := range []string{"k get pods -l app=test", "k list pods --selector=app=test"} {
		check("b", v+" --field-selector=status.phase=Running -o name", "pod/filtered", 0)
	}
	req, _ := http.NewRequestWithContext(ctx, "POST", api.URL+"/api/console/names", strings.NewReader(`{"resource":"pod","namespace":"override"}`))
	req.Header.Set("Authorization", "Bearer synthetic")
	req.Header.Set("X-Kview-Context", "b")
	nr, err := api.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	names, err := io.ReadAll(nr.Body)
	_ = nr.Body.Close()
	if err != nil || nr.StatusCode != 200 || strings.TrimSpace(string(names)) != `{"names":["wanted"]}` {
		t.Fatalf("names: %s %s %v", nr.Status, names, err)
	}
	logCtx, stopLogs := context.WithCancel(ctx)
	defer stopLogs()
	res := do(logCtx, "b", "k log -f deployment/web app", "synthetic", "")
	defer func() { _ = res.Body.Close() }()
	scanner := bufio.NewScanner(res.Body)
	if !scanner.Scan() || !strings.Contains(scanner.Text(), "Using pod/fixture") || !scanner.Scan() || !strings.Contains(scanner.Text(), "fixture line") {
		t.Fatal("missing live log output", scanner.Text())
	}
	wait(started, "b")
	a := watch("a")
	stopLogs()
	wait(stopped, "b")
	b := watch("b")
	b()
	wait(stopped, "b")
	a()
	wait(stopped, "a")
	if mgr.ActiveContext() != "a" {
		t.Fatal("active context changed")
	}
}
