package helm

import (
	"bytes"
	"compress/gzip"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"helm.sh/helm/v4/pkg/action"
	"helm.sh/helm/v4/pkg/kube"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"

	"github.com/korex-labs/kview/v5/internal/cluster"
)

func TestHelmActionPolicies(t *testing.T) {
	cfg := action.NewConfiguration()
	install := newHelmInstall(cfg, HelmInstallRequest{Namespace: "apps", Release: "demo", CreateNamespace: true})
	if install.ServerSideApply || !install.CreateNamespace || install.WaitStrategy != kube.HookOnlyStrategy || install.RollbackOnFailure {
		t.Fatal("install must use client-side create without waiting for workloads")
	}
	for _, force := range []bool{false, true} {
		u := newHelmUpgrade(cfg, HelmUpgradeRequest{Namespace: "apps", Force: force})
		if u.ForceReplace != force || u.ForceConflicts || u.ServerSideApply != "false" || u.WaitStrategy != kube.HookOnlyStrategy || u.RollbackOnFailure || u.DryRunStrategy != action.DryRunNone {
			t.Errorf("upgrade policy changed for force=%v", force)
		}
		re := newHelmReinstall(cfg, HelmReinstallRequest{Namespace: "apps", Force: force})
		if re.ForceReplace != force || re.ForceConflicts || re.ServerSideApply != "false" || re.WaitStrategy != kube.LegacyStrategy || !re.RollbackOnFailure || re.Timeout != 5*time.Minute || !re.ReuseValues || re.ResetValues || re.DryRunStrategy != action.DryRunClient {
			t.Errorf("reinstall policy changed for force=%v", force)
		}
	}
	rb := newHelmRollback(cfg, HelmRollbackRequest{Revision: 3})
	if rb.Version != 3 || !rb.DisableHooks || !rb.CleanupOnFail || rb.WaitStrategy != kube.LegacyStrategy || rb.ServerSideApply != "false" || rb.Timeout != 5*time.Minute {
		t.Fatal("rollback policy changed")
	}
}

// Encode the Helm 3 wire format independently of the current SDK (no apply_method).
func v3Secret(t *testing.T, revision int) corev1.Secret {
	t.Helper()
	var buf bytes.Buffer
	z := gzip.NewWriter(&buf)
	_, err := fmt.Fprintf(z, `{"name":"demo","namespace":"apps","version":%d,"info":{"status":"deployed","last_deployed":"2024-01-01T00:00:00Z"},"chart":{"metadata":{"name":"web","version":"1.0.0"}},"manifest":"kind: ConfigMap","config":{"replicas":2},"hooks":[{"name":"init","events":["pre-install"]}]}`, revision)
	if err != nil {
		t.Fatal(err)
	}
	if err := z.Close(); err != nil {
		t.Fatal(err)
	}
	return corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: fmt.Sprintf("sh.helm.release.v1.demo.v%d", revision), Namespace: "apps", Labels: map[string]string{"owner": "helm", "name": "demo", "status": "deployed", "version": fmt.Sprint(revision)}}, Type: "helm.sh/release.v1", Data: map[string][]byte{"release": []byte(base64.StdEncoding.EncodeToString(buf.Bytes()))}}
}

func TestHelmV3SecretReads(t *testing.T) {
	secrets := corev1.SecretList{Items: []corev1.Secret{v3Secret(t, 1), v3Secret(t, 2)}}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" || (r.URL.Path != "/api/v1/namespaces/apps/secrets" && r.URL.Path != "/api/v1/secrets") {
			t.Errorf("unexpected request %s %s", r.Method, r.URL)
			w.WriteHeader(400)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		if err := json.NewEncoder(w).Encode(secrets); err != nil {
			t.Error(err)
		}
	}))
	defer srv.Close()
	c := &cluster.Clients{Clientset: kubernetes.NewForConfigOrDie(&rest.Config{Host: srv.URL})}
	releases, err := ListHelmReleases(t.Context(), c, "apps")
	if err != nil || len(releases) != 1 || releases[0].Revision != 2 || releases[0].ChartName != "web" {
		t.Fatalf("list: %+v %v", releases, err)
	}
	d, err := GetHelmReleaseDetails(t.Context(), c, "apps", "demo")
	if err != nil || len(d.History) != 2 || d.History[0].Revision != 2 || d.Summary.LastDeployed == 0 || d.Manifest != "kind: ConfigMap" || len(d.Hooks) != 1 || !strings.Contains(d.Values, "replicas: 2") {
		t.Fatalf("details: %+v %v", d, err)
	}
	charts, err := ListHelmCharts(t.Context(), c)
	if err != nil || len(charts) != 1 {
		t.Fatalf("charts: %+v %v", charts, err)
	}
}
