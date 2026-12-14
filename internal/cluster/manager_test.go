package cluster

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

type testLogger struct{}

func (testLogger) Printf(string, ...any) {}

func TestClientsUseStartupSnapshot(t *testing.T) {
	api := func(name string) *httptest.Server {
		s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/prefix/api/v1/namespaces" {
				t.Errorf("unexpected request to %s: %s", name, r.URL)
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = fmt.Fprintf(w, `{"apiVersion":"v1","kind":"NamespaceList","items":[{"metadata":{"name":%q}}]}`, name)
		}))
		t.Cleanup(s.Close)
		return s
	}
	initial, replacement := api("initial"), api("replacement")
	for _, tc := range []struct {
		name        string
		named, warm bool
	}{
		{"active/cold", false, false}, {"active/warm", false, true},
		{"named/cold", true, false}, {"named/warm", true, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			file := filepath.Join(t.TempDir(), "config")
			writeConfig := func(server string) {
				t.Helper()
				cfg := fmt.Sprintf(`apiVersion: v1
kind: Config
clusters:
- name: target
  cluster: {server: "%s/prefix"}
contexts:
- name: test
  context: {cluster: target}
current-context: test
`, server)
				if err := os.WriteFile(file, []byte(cfg), 0600); err != nil {
					t.Fatal(err)
				}
			}
			writeConfig(initial.URL)
			mgr, err := NewManagerWithLoggerAndConfig(testLogger{}, file)
			if err != nil {
				t.Fatal(err)
			}
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			get := func() *Clients {
				t.Helper()
				var clients *Clients
				var name string
				var err error
				if tc.named {
					clients, name, err = mgr.GetClientsForContext(ctx, "test")
				} else {
					clients, name, err = mgr.GetClients(ctx)
				}
				if err != nil || name != "test" {
					t.Fatalf("context %q: %v", name, err)
				}
				return clients
			}
			var cached *Clients
			if tc.warm {
				cached = get()
			}
			writeConfig(replacement.URL)
			clients := get()
			if tc.warm && clients != cached {
				t.Fatal("cached clients replaced")
			}
			list, err := clients.Clientset.CoreV1().Namespaces().List(ctx, metav1.ListOptions{})
			if err != nil {
				t.Fatal(err)
			}
			if len(list.Items) != 1 || list.Items[0].Name != "initial" {
				t.Fatalf("expected startup API, got %v", list.Items)
			}
			cfg, err := mgr.RESTConfigForContext("test")
			if err != nil {
				t.Fatal(err)
			}
			if cfg.Host != initial.URL+"/prefix" || clients.RestConfig.Host != cfg.Host {
				t.Fatalf("REST host %q, client host %q", cfg.Host, clients.RestConfig.Host)
			}
		})
	}
}

func TestKubeconfigLocationsUsesExplicitConfigBeforeEnv(t *testing.T) {
	t.Setenv("KUBECONFIG", filepath.Join("env", "config"))

	got, explicit := kubeconfigLocations(filepath.Join("flag", "config"))
	want := []string{filepath.Join("flag", "config")}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("locations = %v, want %v", got, want)
	}
	if !explicit {
		t.Fatal("explicit = false, want true")
	}
}

func TestKubeconfigLocationsSplitsPathList(t *testing.T) {
	first := filepath.Join("first", "config")
	second := filepath.Join("second", "config")
	got, explicit := kubeconfigLocations(first + string(os.PathListSeparator) + second)
	want := []string{first, second}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("locations = %v, want %v", got, want)
	}
	if !explicit {
		t.Fatal("explicit = false, want true")
	}
}

func TestBuildLoadingRulesDoesNotFallbackWhenExplicitConfigHasNoFiles(t *testing.T) {
	rules := buildLoadingRules(nil, true)
	if got := rules.GetLoadingPrecedence(); len(got) != 0 {
		t.Fatalf("loading precedence = %v, want empty", got)
	}
}

func TestExpandKubeconfigLocationsExpandsDirectoryInNameOrder(t *testing.T) {
	dir := t.TempDir()
	first := filepath.Join(dir, "a.yaml")
	second := filepath.Join(dir, "b.yaml")
	nested := filepath.Join(dir, "nested")
	for _, path := range []string{second, first} {
		if err := os.WriteFile(path, []byte("apiVersion: v1\n"), 0o600); err != nil {
			t.Fatalf("write %s: %v", path, err)
		}
	}
	if err := os.Mkdir(nested, 0o700); err != nil {
		t.Fatalf("mkdir %s: %v", nested, err)
	}

	got := expandKubeconfigLocations(testLogger{}, []string{dir})
	want := []string{first, second}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("files = %v, want %v", got, want)
	}
}
