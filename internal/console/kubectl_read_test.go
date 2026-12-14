package console

import (
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"

	"sigs.k8s.io/yaml"
)

func TestDescribePodViewerSections(t *testing.T) {
	var events atomic.Int32
	cfg := observeFixture(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/selected/api/v1/namespaces/ns/pods/x":
			_, _ = fmt.Fprint(w, `{"apiVersion":"v1","kind":"Pod","metadata":{"namespace":"ns","name":"x","uid":"p1","managedFields":[],"annotations":{"kubectl.kubernetes.io/last-applied-configuration":"omit"},"ownerReferences":[{"controller":true,"kind":"ReplicaSet","name":"web"}]},
"spec":{"nodeName":"node1","initContainers":[{"name":"init"}],"containers":[{"name":"web","image":"web-image"},{"name":"side"}],"ephemeralContainers":[{"name":"debug"}]},
"status":{"phase":"Running","podIP":"10.0.0.3","conditions":[{"type":"Ready","status":"False","reason":"ContainersNotReady"}],"containerStatuses":[{"name":"side","ready":true,"state":{"running":{}}},{"name":"web","restartCount":4,"state":{"waiting":{"reason":"CrashLoopBackOff"}},"lastState":{"terminated":{"reason":"OOMKilled","exitCode":137}}}]}}`)
		case "/selected/api/v1/namespaces/ns/events":
			events.Add(1)
			if r.URL.Query().Get("fieldSelector") != "involvedObject.kind=Pod,involvedObject.name=x,involvedObject.uid=p1" || r.URL.Query().Get("limit") != "100" {
				t.Error(r.URL)
			}
			_, _ = fmt.Fprint(w, `{"apiVersion":"v1","kind":"EventList","items":[{"type":"Warning","reason":"BackOff","message":"retry"}]}`)
		default:
			t.Errorf("unexpected request %s", r.URL)
		}
	})
	const header = "Name: x\nNamespace: ns\nKind: Pod\nAPI Version: v1\n"
	for _, flag := range []string{"", " --show-events=false"} {
		out, err := runObserve(t.Context(), cfg, "describe pod/x"+flag)
		body, tail, found := strings.Cut(strings.TrimPrefix(out, header), "Events:\n")
		if err != nil || !strings.HasPrefix(out, header) || found != (flag == "") || found && tail != "  Warning  BackOff  retry\n" || strings.Contains(body, "managedFields") || strings.Contains(body, "omit") {
			t.Fatalf("sections: %q %v", out, err)
		}
		var doc map[string]any
		if err := yaml.Unmarshal([]byte(body), &doc); err != nil || doc["spec"] == nil || doc["status"] == nil {
			t.Fatalf("viewer YAML: %s %v", body, err)
		}
		summary := fmt.Sprint(doc["Diagnostics"])
		for _, want := range []string{"ReplicaSet/web", "node1", "10.0.0.3", "1/2", "init", "debug", "web-image", "ContainersNotReady", "CrashLoopBackOff", "OOMKilled", "137", "restarts:4"} {
			if !strings.Contains(summary, want) {
				t.Errorf("missing %q: %s", want, summary)
			}
		}
	}
	if events.Load() != 1 {
		t.Fatal("unexpected event count")
	}
}

type partialLog struct {
	out  *strings.Builder
	sent bool
}

func (p *partialLog) Read(b []byte) (int, error) {
	if !p.sent {
		p.sent = true
		return copy(b, "part"), nil
	}
	if p.out.String() != "src part" {
		return 0, fmt.Errorf("first fragment buffered")
	}
	return copy(b, "ial\nnext"), io.EOF
}
func TestPrefixWhileFollowing(t *testing.T) {
	var out strings.Builder
	if err := copyPrefixedLogs(&out, &partialLog{out: &out}, "src "); err != nil || out.String() != "src partial\nsrc next" {
		t.Fatalf("%q: %v", out.String(), err)
	}
}
func TestLogPrefix(t *testing.T) {
	payload := strings.Repeat("w", 70000) + "\n\nend"
	cfg := observeFixture(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/selected/api/v1/namespaces/ns/pods/x/log" || r.URL.Query().Get("container") != "main" || r.URL.Query().Get("sinceSeconds") != "2" || r.URL.Query().Has("prefix") {
			t.Error(r.URL)
		}
		_, _ = fmt.Fprint(w, payload)
	})
	out, err := runObserve(t.Context(), cfg, "logs pod/x main --prefix --since=1.6s")
	const p = "[pod/x/main] "
	if err != nil || out != p+strings.ReplaceAll(payload, "\n", "\n"+p) {
		t.Fatalf("prefix: %d bytes %v", len(out), err)
	}
}

func TestReadInvalidFlags(t *testing.T) {
	cfg := observeFixture(t, func(w http.ResponseWriter, r *http.Request) { t.Error(r.URL) })
	for _, line := range []string{
		"logs x --prefix", "logs x --all-containers", "get pods --show-labels -o json", "get pods --raw=/api",
		"wait pod/x --for=jsonpath={.items[*]}", "wait pod/x --for=jsonpath={..x}", "wait pod/x --for=create --for=delete",
		"rollout history deploy/x -o yaml", "rollout history deploy/x --revision=1 -o template",
		"explain pod --api-version=../v1", "explain pod --api-version=apps/v1",
	} {
		if _, err := runObserve(t.Context(), cfg, line); err == nil {
			t.Errorf("accepted %s", line)
		}
	}
}
