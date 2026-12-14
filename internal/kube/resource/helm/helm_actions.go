package helm

import (
	"context"
	"fmt"
	"log/slog"
	"math"
	"strconv"
	"strings"
	"time"

	"helm.sh/helm/v4/pkg/action"
	"helm.sh/helm/v4/pkg/chart/loader"
	"helm.sh/helm/v4/pkg/cli"
	helmkube "helm.sh/helm/v4/pkg/kube"
	"k8s.io/apimachinery/pkg/api/meta"
	"k8s.io/client-go/discovery"
	"k8s.io/client-go/discovery/cached/memory"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/restmapper"
	"k8s.io/client-go/tools/clientcmd"
	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"
	syaml "sigs.k8s.io/yaml"

	"github.com/korex-labs/kview/v5/internal/cluster"
	kube "github.com/korex-labs/kview/v5/internal/kube"
	kubeactions "github.com/korex-labs/kview/v5/internal/kube/actions"
)

// helmActionConfig builds a Helm action.Configuration bound to a specific
// context's rest.Config and namespace.
func helmActionConfig(restCfg *rest.Config, namespace string) (*action.Configuration, error) {
	cfg := action.NewConfiguration(action.ConfigurationSetLogger(slog.DiscardHandler))
	getter := &staticRESTClientGetter{restConfig: restCfg, namespace: namespace}
	if err := cfg.Init(getter, namespace, "secrets"); err != nil {
		return nil, fmt.Errorf("helm config init: %w", err)
	}
	return cfg, nil
}

// staticRESTClientGetter implements genericclioptions.RESTClientGetter
// using an already-built rest.Config. This preserves exec-based auth (OIDC).
type staticRESTClientGetter struct {
	restConfig *rest.Config
	namespace  string
}

func (g *staticRESTClientGetter) ToRESTConfig() (*rest.Config, error) {
	return g.restConfig, nil
}

func (g *staticRESTClientGetter) ToDiscoveryClient() (discovery.CachedDiscoveryInterface, error) {
	dc, err := discovery.NewDiscoveryClientForConfig(g.restConfig)
	if err != nil {
		return nil, err
	}
	return memory.NewMemCacheClient(dc), nil
}

func (g *staticRESTClientGetter) ToRESTMapper() (meta.RESTMapper, error) {
	dc, err := g.ToDiscoveryClient()
	if err != nil {
		return nil, err
	}
	return restmapper.NewDeferredDiscoveryRESTMapper(dc), nil
}

func (g *staticRESTClientGetter) ToRawKubeConfigLoader() clientcmd.ClientConfig {
	return &staticClientConfig{namespace: g.namespace}
}

// staticClientConfig is a minimal clientcmd.ClientConfig that only returns namespace.
type staticClientConfig struct {
	namespace string
}

func (c *staticClientConfig) RawConfig() (clientcmdapi.Config, error) {
	return clientcmdapi.Config{}, nil
}

func (c *staticClientConfig) ClientConfig() (*rest.Config, error) {
	return nil, fmt.Errorf("not supported")
}

func (c *staticClientConfig) Namespace() (string, bool, error) {
	return c.namespace, false, nil
}

func (c *staticClientConfig) ConfigAccess() clientcmd.ConfigAccess {
	return nil
}

// ---------- Helm Uninstall ----------

type HelmUninstallRequest struct {
	Namespace   string `json:"namespace"`
	Release     string `json:"release"`
	KeepHistory bool   `json:"keepHistory"`
}

type HelmActionResult struct {
	Status  string         `json:"status"`
	Message string         `json:"message,omitempty"`
	Details map[string]any `json:"details,omitempty"`
}

// Helm 4 requests SSA unconditionally for delete hooks. Keep v3 create semantics.
type uninstallClient struct{ helmkube.Interface }

func (c uninstallClient) Create(resources helmkube.ResourceList, opts ...helmkube.ClientCreateOption) (*helmkube.Result, error) {
	return c.Interface.Create(resources, append(opts, helmkube.ClientCreateOptionServerSideApply(false, false))...)
}

func HelmUninstall(_ context.Context, c *cluster.Clients, req HelmUninstallRequest) (*HelmActionResult, error) {
	cfg, err := helmActionConfig(c.RestConfig, req.Namespace)
	if err != nil {
		return nil, err
	}

	cfg.KubeClient = uninstallClient{cfg.KubeClient}
	uninstall := action.NewUninstall(cfg)
	uninstall.WaitStrategy = helmkube.HookOnlyStrategy
	uninstall.KeepHistory = req.KeepHistory

	resp, err := uninstall.Run(req.Release)
	if err != nil {
		return nil, err
	}

	info := ""
	if resp != nil && resp.Info != "" {
		info = resp.Info
	}

	return &HelmActionResult{
		Status:  "ok",
		Message: "uninstalled",
		Details: map[string]any{
			"release": req.Release,
			"info":    info,
		},
	}, nil
}

// ---------- Helm Upgrade ----------

type HelmUpgradeRequest struct {
	Namespace  string `json:"namespace"`
	Release    string `json:"release"`
	Chart      string `json:"chart"`
	Version    string `json:"version"`
	ValuesYaml string `json:"valuesYaml"`
	Force      bool   `json:"force"`
}

// Pin client-side updates even when a release was last written with SSA.
func newHelmUpgrade(cfg *action.Configuration, req HelmUpgradeRequest) *action.Upgrade {
	upgrade := action.NewUpgrade(cfg)
	upgrade.ServerSideApply = "false"
	upgrade.WaitStrategy = helmkube.HookOnlyStrategy
	upgrade.Namespace = req.Namespace
	upgrade.ForceReplace = req.Force
	return upgrade
}

func HelmUpgrade(_ context.Context, c *cluster.Clients, req HelmUpgradeRequest) (*HelmActionResult, error) {
	cfg, err := helmActionConfig(c.RestConfig, req.Namespace)
	if err != nil {
		return nil, err
	}

	upgrade := newHelmUpgrade(cfg, req)
	if req.Version != "" {
		upgrade.Version = req.Version
	}

	vals, err := parseValuesYaml(req.ValuesYaml)
	if err != nil {
		return nil, fmt.Errorf("invalid valuesYaml: %w", err)
	}

	chartPath, err := upgrade.LocateChart(req.Chart, cli.New())
	if err != nil {
		return nil, fmt.Errorf("locate chart: %w", err)
	}

	ch, err := loader.Load(chartPath)
	if err != nil {
		return nil, fmt.Errorf("load chart: %w", err)
	}

	rel, err := releaseV1(upgrade.Run(req.Release, ch, vals))
	if err != nil {
		return nil, err
	}

	return &HelmActionResult{
		Status:  "ok",
		Message: fmt.Sprintf("upgraded to revision %d", rel.Version),
		Details: map[string]any{
			"release":  rel.Name,
			"revision": rel.Version,
			"status":   releaseStatus(rel),
			"force":    req.Force,
		},
	}, nil
}

// ---------- Helm Install ----------

type HelmInstallRequest struct {
	Namespace       string `json:"namespace"`
	Release         string `json:"release"`
	Chart           string `json:"chart"`
	Version         string `json:"version"`
	ValuesYaml      string `json:"valuesYaml"`
	CreateNamespace bool   `json:"createNamespace"`
}

func newHelmInstall(cfg *action.Configuration, req HelmInstallRequest) *action.Install {
	install := action.NewInstall(cfg)
	install.ServerSideApply = false
	install.WaitStrategy = helmkube.HookOnlyStrategy
	install.ReleaseName = req.Release
	install.Namespace = req.Namespace
	install.CreateNamespace = req.CreateNamespace
	return install
}

func HelmInstall(_ context.Context, c *cluster.Clients, req HelmInstallRequest) (*HelmActionResult, error) {
	cfg, err := helmActionConfig(c.RestConfig, req.Namespace)
	if err != nil {
		return nil, err
	}

	install := newHelmInstall(cfg, req)
	if req.Version != "" {
		install.Version = req.Version
	}

	vals, err := parseValuesYaml(req.ValuesYaml)
	if err != nil {
		return nil, fmt.Errorf("invalid valuesYaml: %w", err)
	}

	chartPath, err := install.LocateChart(req.Chart, cli.New())
	if err != nil {
		return nil, fmt.Errorf("locate chart: %w", err)
	}

	ch, err := loader.Load(chartPath)
	if err != nil {
		return nil, fmt.Errorf("load chart: %w", err)
	}

	rel, err := releaseV1(install.Run(ch, vals))
	if err != nil {
		return nil, err
	}

	return &HelmActionResult{
		Status:  "ok",
		Message: fmt.Sprintf("installed revision %d", rel.Version),
		Details: map[string]any{
			"release":  rel.Name,
			"revision": rel.Version,
			"status":   releaseStatus(rel),
		},
	}, nil
}

// ---------- Helm Reinstall ----------

type HelmReinstallRequest struct {
	Namespace string `json:"namespace"`
	Release   string `json:"release"`
	Force     bool   `json:"force"`
}

func newHelmReinstall(cfg *action.Configuration, req HelmReinstallRequest) *action.Upgrade {
	upgrade := newHelmUpgrade(cfg, HelmUpgradeRequest{Namespace: req.Namespace, Force: req.Force})
	upgrade.ReuseValues = true
	upgrade.WaitStrategy = helmkube.LegacyStrategy
	upgrade.RollbackOnFailure = true
	upgrade.Timeout = 5 * time.Minute

	upgrade.DryRunStrategy = action.DryRunClient
	return upgrade
}

func HelmReinstall(ctx context.Context, c *cluster.Clients, req HelmReinstallRequest) (*HelmActionResult, error) {
	cfg, err := helmActionConfig(c.RestConfig, req.Namespace)
	if err != nil {
		return nil, err
	}

	get := action.NewGet(cfg)
	rel, err := releaseV1(get.Run(req.Release))
	if err != nil {
		return nil, err
	}

	if rel.Chart == nil {
		return nil, fmt.Errorf("reinstall unavailable: release has no chart data")
	}

	// --- fallback: no templates → server-side apply stored manifest ---
	if len(rel.Chart.Templates) == 0 {
		if strings.TrimSpace(rel.Manifest) == "" {
			return nil, fmt.Errorf("reinstall unavailable: release has no templates and empty stored manifest")
		}

		applied, skipped, err := kube.ApplyManifest(ctx, c, req.Namespace, rel.Manifest)
		if err != nil {
			return nil, err
		}

		return &HelmActionResult{
			Status:  "ok",
			Message: "reapplied manifest",
			Details: map[string]any{
				"release":  req.Release,
				"revision": rel.Version,
				"applied":  applied,
				"skipped":  skipped,
			},
		}, nil
	}

	// --- normal path: upgrade-based reinstall ---
	upgrade := newHelmReinstall(cfg, req)
	preview, err := releaseV1(upgrade.Run(req.Release, rel.Chart, map[string]any{}))
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(preview.Manifest) == "" {
		return nil, fmt.Errorf("reinstall aborted: rendered manifest is empty (would remove resources)")
	}

	upgrade.DryRunStrategy = action.DryRunNone
	res, err := releaseV1(upgrade.Run(req.Release, rel.Chart, map[string]any{}))
	if err != nil {
		return nil, err
	}

	return &HelmActionResult{
		Status:  "ok",
		Message: "reinstalled",
		Details: map[string]any{
			"release":  res.Name,
			"revision": res.Version,
			"status":   releaseStatus(res),
			"force":    req.Force,
		},
	}, nil
}

// ---------- Helm Rollback ----------

type HelmRollbackRequest struct {
	Namespace string `json:"namespace"`
	Release   string `json:"release"`
	Revision  int    `json:"revision"`
}

func newHelmRollback(cfg *action.Configuration, req HelmRollbackRequest) *action.Rollback {
	rollback := action.NewRollback(cfg)
	rollback.Version = req.Revision
	rollback.DisableHooks = true
	rollback.WaitStrategy = helmkube.LegacyStrategy
	rollback.ServerSideApply = "false"
	rollback.CleanupOnFail = true
	rollback.Timeout = 5 * time.Minute
	return rollback
}

func HelmRollback(_ context.Context, c *cluster.Clients, req HelmRollbackRequest) (*HelmActionResult, error) {
	cfg, err := helmActionConfig(c.RestConfig, req.Namespace)
	if err != nil {
		return nil, err
	}
	if req.Revision <= 0 {
		return nil, fmt.Errorf("rollback requires revision > 0")
	}

	rollback := newHelmRollback(cfg, req)

	if err := rollback.Run(req.Release); err != nil {
		return nil, err
	}

	return &HelmActionResult{
		Status:  "ok",
		Message: fmt.Sprintf("rolled back to revision %d", req.Revision),
		Details: map[string]any{
			"release":  req.Release,
			"revision": req.Revision,
			"hooks":    "disabled",
		},
	}, nil
}

// ---------- ActionRegistry handlers ----------

// HandleHelmInstall dispatches the "helm.install" action from the unified ActionRegistry.
func HandleHelmInstall(ctx context.Context, c *cluster.Clients, req kubeactions.ActionRequest) (*kubeactions.ActionResult, error) {
	if req.Namespace == "" || req.Name == "" {
		return &kubeactions.ActionResult{Status: "error", Message: "namespace and release name are required"}, nil
	}
	chart, _ := req.Params["chart"].(string)
	if chart == "" {
		return &kubeactions.ActionResult{Status: "error", Message: "params.chart is required"}, nil
	}
	version, _ := req.Params["version"].(string)
	valuesYaml, _ := req.Params["valuesYaml"].(string)
	createNamespace, createNamespaceResult := helmBoolParam(req.Params, "createNamespace")
	if createNamespaceResult != nil {
		return createNamespaceResult, nil
	}
	result, err := HelmInstall(ctx, c, HelmInstallRequest{
		Namespace:       req.Namespace,
		Release:         req.Name,
		Chart:           chart,
		Version:         version,
		ValuesYaml:      valuesYaml,
		CreateNamespace: createNamespace,
	})
	if err != nil {
		return nil, err
	}
	return &kubeactions.ActionResult{Status: result.Status, Message: result.Message, Details: result.Details}, nil
}

// HandleHelmUninstall dispatches the "helm.uninstall" action from the unified ActionRegistry.
func HandleHelmUninstall(ctx context.Context, c *cluster.Clients, req kubeactions.ActionRequest) (*kubeactions.ActionResult, error) {
	if req.Namespace == "" || req.Name == "" {
		return &kubeactions.ActionResult{Status: "error", Message: "namespace and release name are required"}, nil
	}
	result, err := HelmUninstall(ctx, c, HelmUninstallRequest{
		Namespace:   req.Namespace,
		Release:     req.Name,
		KeepHistory: false,
	})
	if err != nil {
		return nil, err
	}
	return &kubeactions.ActionResult{Status: result.Status, Message: result.Message, Details: result.Details}, nil
}

// HandleHelmReinstall dispatches the "helm.reinstall" action from the unified ActionRegistry.
func HandleHelmReinstall(ctx context.Context, c *cluster.Clients, req kubeactions.ActionRequest) (*kubeactions.ActionResult, error) {
	if req.Namespace == "" || req.Name == "" {
		return &kubeactions.ActionResult{Status: "error", Message: "namespace and release name are required"}, nil
	}
	force, forceResult := helmBoolParam(req.Params, "force")
	if forceResult != nil {
		return forceResult, nil
	}
	result, err := HelmReinstall(ctx, c, HelmReinstallRequest{
		Namespace: req.Namespace,
		Release:   req.Name,
		Force:     force,
	})
	if err != nil {
		return nil, err
	}
	return &kubeactions.ActionResult{Status: result.Status, Message: result.Message, Details: result.Details}, nil
}

// HandleHelmUpgrade dispatches the "helm.upgrade" action from the unified ActionRegistry.
func HandleHelmUpgrade(ctx context.Context, c *cluster.Clients, req kubeactions.ActionRequest) (*kubeactions.ActionResult, error) {
	if req.Namespace == "" || req.Name == "" {
		return &kubeactions.ActionResult{Status: "error", Message: "namespace and release name are required"}, nil
	}
	chart, _ := req.Params["chart"].(string)
	if chart == "" {
		return &kubeactions.ActionResult{Status: "error", Message: "params.chart is required"}, nil
	}
	version, _ := req.Params["version"].(string)
	valuesYaml, _ := req.Params["valuesYaml"].(string)
	force, forceResult := helmBoolParam(req.Params, "force")
	if forceResult != nil {
		return forceResult, nil
	}
	result, err := HelmUpgrade(ctx, c, HelmUpgradeRequest{
		Namespace:  req.Namespace,
		Release:    req.Name,
		Chart:      chart,
		Version:    version,
		ValuesYaml: valuesYaml,
		Force:      force,
	})
	if err != nil {
		return nil, err
	}
	return &kubeactions.ActionResult{Status: result.Status, Message: result.Message, Details: result.Details}, nil
}

// HandleHelmRollback dispatches the "helm.rollback" action from the unified ActionRegistry.
func HandleHelmRollback(ctx context.Context, c *cluster.Clients, req kubeactions.ActionRequest) (*kubeactions.ActionResult, error) {
	if req.Namespace == "" || req.Name == "" {
		return &kubeactions.ActionResult{Status: "error", Message: "namespace and release name are required"}, nil
	}
	revision, revisionResult := helmNumericParam(req.Params, "revision")
	if revisionResult != nil {
		return revisionResult, nil
	}
	result, err := HelmRollback(ctx, c, HelmRollbackRequest{
		Namespace: req.Namespace,
		Release:   req.Name,
		Revision:  revision,
	})
	if err != nil {
		return nil, err
	}
	return &kubeactions.ActionResult{Status: result.Status, Message: result.Message, Details: result.Details}, nil
}

// ---------- helpers ----------

func helmBoolParam(params map[string]any, key string) (bool, *kubeactions.ActionResult) {
	raw, ok := params[key]
	if !ok {
		return false, nil
	}
	value, ok := raw.(bool)
	if !ok {
		return false, &kubeactions.ActionResult{Status: "error", Message: fmt.Sprintf("params.%s must be a boolean", key)}
	}
	return value, nil
}

func helmNumericParam(params map[string]any, key string) (int, *kubeactions.ActionResult) {
	raw, ok := params[key]
	if !ok {
		return 0, &kubeactions.ActionResult{Status: "error", Message: fmt.Sprintf("params.%s is required", key)}
	}
	switch value := raw.(type) {
	case float64:
		if math.IsNaN(value) || math.IsInf(value, 0) || math.Trunc(value) != value {
			return 0, &kubeactions.ActionResult{Status: "error", Message: fmt.Sprintf("params.%s must be an integer", key)}
		}
		return int(value), nil
	case int:
		return value, nil
	case int32:
		return int(value), nil
	case int64:
		return int(value), nil
	case string:
		value = strings.TrimSpace(value)
		if value == "" {
			return 0, &kubeactions.ActionResult{Status: "error", Message: fmt.Sprintf("params.%s is required", key)}
		}
		parsed, err := strconv.Atoi(value)
		if err != nil {
			return 0, &kubeactions.ActionResult{Status: "error", Message: fmt.Sprintf("params.%s must be an integer", key)}
		}
		return parsed, nil
	default:
		return 0, &kubeactions.ActionResult{Status: "error", Message: fmt.Sprintf("params.%s must be numeric", key)}
	}
}

func parseValuesYaml(raw string) (map[string]any, error) {
	if raw == "" {
		return map[string]any{}, nil
	}
	var vals map[string]any
	if err := syaml.Unmarshal([]byte(raw), &vals); err != nil {
		return nil, err
	}
	if vals == nil {
		vals = map[string]any{}
	}
	return vals, nil
}
