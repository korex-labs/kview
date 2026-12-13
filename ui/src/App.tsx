import { useInstallationStatistics } from "./installationStatistics";
import OutreachDialog from "./components/OutreachDialog";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Box, CssBaseline, AppBar, Toolbar, Typography, Snackbar, Alert } from "@mui/material";
import Brightness7Icon from "@mui/icons-material/Brightness7";
import RefreshIcon from "@mui/icons-material/Refresh";
import DarkModeIcon from "@mui/icons-material/DarkMode";
import BrightnessAutoIcon from "@mui/icons-material/BrightnessAuto";
import ConstructionIcon from "@mui/icons-material/Construction";
import HelpOutlineIcon from "@mui/icons-material/HelpOutlineOutlined";
import HeaderLogo from "./components/HeaderLogo";
import ClusterDetailsButton from "./components/ClusterDetailsDialog";
import Sidebar from "./components/Sidebar";
import { apiGet, apiGetWithContext, apiPost, setApiDefaultContext } from "./api";
import type { ApiContextsResponse, ApiNamespacesListResponse, ApiViewResourcesResponse, InvestigationSnapshot } from "./types/api";
import {
  loadState,
  recordRecentSection,
  saveState,
  setSidebarGroupCollapsed,
  toggleFavouriteNamespace,
  type AppStateV1,
  type Section,
} from "./state";
import { useConnectionState } from "./connectionState";
import ConnectionBanner from "./components/shared/ConnectionBanner";
import { AppIconButton } from "./components/shared/AppActions";
import { LocalTerminalMenu, LocalTerminalProvider } from "./components/activity/localTerminals";
import ActivityPanel from "./components/activity/ActivityPanel";
import { ActiveContextProvider, useActiveContext } from "./activeContext";
import MutationProvider from "./components/mutations/MutationProvider";
import { ThemeProvider, useThemeMode } from "./theme/ThemeProvider";
import { UserSettingsProvider, useUserSettings } from "./settingsContext";
import GlobalSearchInput, { type GlobalSearchFocusRequest } from "./components/search/GlobalSearchInput";
import DataplaneSearchDrawer from "./components/search/DataplaneSearchDrawer";
import type { ResourceDrawerDestination } from "./components/shared/resourceMapIdentity";
import type { ApiDataplaneSearchItem } from "./types/api";
import StartupDialog, { type StartupKubeconfigInfo, type StartupStep, type StartupStepStatus } from "./components/StartupDialog";
import { dataplaneSearchSectionByKind } from "./constants/resourceSections";
import { dataplaneSettingsForContext } from "./settings";
import { buildDataplaneBundleForSync } from "./dataplaneSync";
import { dispatchApplyFocusedResourceView } from "./focusedResourceViews";
import usePageVisible from "./utils/usePageVisible";
import { applyViewResourceDescriptors, isClusterScopedSection } from "./utils/k8sResources";
import {
  setPerformanceDiagnosticsContext,
  setPerformanceDiagnosticsEnabled,
} from "./utils/performanceDiagnostics";
import useBackendStatusPolling from "./hooks/useBackendStatusPolling";
import useNamespaceInventory from "./hooks/useNamespaceInventory";
import useViewNavigation from "./hooks/useViewNavigation";
import KeyboardProvider from "./keyboard/KeyboardProvider";
import { SignalMemoryProvider } from "./signalMemory";
import { QuickSignalExclusionProvider } from "./components/shared/QuickSignalExclusion";
import { dispatchSignalExclusionsChanged } from "./signalExclusions";
import "./styles/theme.css";

const SettingsView = React.lazy(() => import("./components/settings/SettingsView"));
const HelpView = React.lazy(() => import("./components/help/HelpView"));
const DashboardView = React.lazy(() => import("./components/resources/dashboard/DashboardView"));
const NodesTable = React.lazy(() => import("./components/resources/nodes/NodesTable"));
const NamespacesTable = React.lazy(() => import("./components/resources/namespaces/NamespacesTable"));
const PodsTable = React.lazy(() => import("./components/resources/pods/PodsTable"));
const DeploymentsTable = React.lazy(() => import("./components/resources/deployments/DeploymentsTable"));
const DaemonSetsTable = React.lazy(() => import("./components/resources/daemonsets/DaemonSetsTable"));
const StatefulSetsTable = React.lazy(() => import("./components/resources/statefulsets/StatefulSetsTable"));
const ReplicaSetsTable = React.lazy(() => import("./components/resources/replicasets/ReplicaSetsTable"));
const ServicesTable = React.lazy(() => import("./components/resources/services/ServicesTable"));
const IngressesTable = React.lazy(() => import("./components/resources/ingresses/IngressesTable"));
const NetworkPoliciesTable = React.lazy(() => import("./components/resources/networkpolicies/NetworkPoliciesTable"));
const JobsTable = React.lazy(() => import("./components/resources/jobs/JobsTable"));
const CronJobsTable = React.lazy(() => import("./components/resources/cronjobs/CronJobsTable"));
const HorizontalPodAutoscalersTable = React.lazy(
  () => import("./components/resources/horizontalpodautoscalers/HorizontalPodAutoscalersTable"),
);
const ConfigMapsTable = React.lazy(() => import("./components/resources/configmaps/ConfigMapsTable"));
const SecretsTable = React.lazy(() => import("./components/resources/secrets/SecretsTable"));
const ServiceAccountsTable = React.lazy(() => import("./components/resources/serviceaccounts/ServiceAccountsTable"));
const RolesTable = React.lazy(() => import("./components/resources/roles/RolesTable"));
const RoleBindingsTable = React.lazy(() => import("./components/resources/rolebindings/RoleBindingsTable"));
const ClusterRolesTable = React.lazy(() => import("./components/resources/clusterroles/ClusterRolesTable"));
const ClusterRoleBindingsTable = React.lazy(() => import("./components/resources/clusterrolebindings/ClusterRoleBindingsTable"));
const BudgetTable = React.lazy(() => import("./components/resources/poddisruptionbudgets/BudgetTable"));
const ControlPlaneTable = React.lazy(() => import("./components/resources/inspection/ControlPlaneTable"));
const StorageTable = React.lazy(() => import("./components/resources/storage/StorageTable"));
const PersistentVolumesTable = React.lazy(() => import("./components/resources/persistentvolumes/PersistentVolumesTable"));
const PersistentVolumeClaimsTable = React.lazy(
  () => import("./components/resources/persistentvolumeclaims/PersistentVolumeClaimsTable"),
);
const ResourceQuotasTable = React.lazy(() => import("./components/resources/resourcequotas/ResourceQuotasTable"));
const LimitRangesTable = React.lazy(() => import("./components/resources/limitranges/LimitRangesTable"));
const HelmReleasesTable = React.lazy(() => import("./components/resources/helm/HelmReleasesTable"));
const HelmChartsTable = React.lazy(() => import("./components/resources/helm/HelmChartsTable"));
const CustomResourceDefinitionsTable = React.lazy(
  () => import("./components/resources/customresourcedefinitions/CustomResourceDefinitionsTable"),
);
const CustomResourcesTable = React.lazy(() => import("./components/resources/customresources/CustomResourcesTable"));
const ClusterCustomResourcesTable = React.lazy(() => import("./components/resources/customresources/ClusterCustomResourcesTable"));

function getToken(): string {
  const u = new URL(window.location.href);
  return u.searchParams.get("token") || "";
}

type ContextOption = NonNullable<ApiContextsResponse["contexts"]>[number];
type BootstrapPhase = "contexts" | "context" | "migration" | "ready" | "no-context" | "error";

function optimisticNamespaceForContext(
  state: AppStateV1,
  contextName: string,
  kubeconfigNamespace?: string,
  fallback?: string,
): string {
  const recent = state.recentNamespacesByContext?.[contextName]?.find(Boolean);
  const favourite = state.favouriteNamespacesByContext?.[contextName]?.find(Boolean);
  return recent || kubeconfigNamespace || favourite || fallback || "default";
}

function startupSteps(phase: BootstrapPhase, detail: Partial<Record<BootstrapPhase, string>>): StartupStep[] {
  const order: Array<{ id: BootstrapPhase; label: string }> = [
    { id: "contexts", label: "Reading kube contexts" },
    { id: "context", label: "Selecting active context" },
    { id: "migration", label: "Checking local cache" },
  ];
  const phaseIndex = order.findIndex((step) => step.id === phase);
  return order.map((step, index) => {
    let status: StartupStepStatus = "pending";
    if (phase === "ready") status = "done";
    else if (phase === "error" && index === Math.max(0, phaseIndex)) status = "error";
    else if (phase === "no-context" && step.id === "contexts") status = "error";
    else if (phaseIndex >= 0 && index < phaseIndex) status = "done";
    else if (step.id === phase) status = "active";
    return { ...step, status, detail: detail[step.id] };
  });
}

function AppInner() {
  const token = useMemo(() => getToken(), []);
  const { settings } = useUserSettings();
  const { health, backendHealth, backendVersion, lastRecoveryShownAt, retryNonce } = useConnectionState();
  const pageVisible = usePageVisible();

  useEffect(() => {
    setPerformanceDiagnosticsEnabled(settings.appearance.performanceDiagnosticsEnabled);
    return () => setPerformanceDiagnosticsEnabled(false);
  }, [settings.appearance.performanceDiagnosticsEnabled]);
  const [recoveryOpen, setRecoveryOpen] = useState(false);
  const [lastRecoverySeenAt, setLastRecoverySeenAt] = useState<number | null>(null);
  const [contexts, setContexts] = useState<ContextOption[]>([]);
  const [activeContext, setActiveContext] = useState<string>("");
  const [bootstrapPhase, setBootstrapPhase] = useState<BootstrapPhase>("contexts");
  const [bootstrapDetail, setBootstrapDetail] = useState<Partial<Record<BootstrapPhase, string>>>({});
  const [bootstrapError, setBootstrapError] = useState<string>("");
  const [kubeconfigInfo, setKubeconfigInfo] = useState<StartupKubeconfigInfo | null>(null);
  const [bootstrapNonce, setBootstrapNonce] = useState(0);
  const [contextSwitching, setContextSwitching] = useState(false);
  const outreachReady = Boolean(token) && bootstrapPhase === "ready" && !contextSwitching;
  useInstallationStatistics(outreachReady ? token : "");
  const contextGeneration = useRef(0);
  const [historyInventory, setHistoryInventory] = useState<{ context: string; token: string; items: Array<{ name: string }> }>();

  const [section, setSection] = useState<Section>("pods");
  const [customResourcesFilterIntent, setCustomResourcesFilterIntent] = useState<{ value: string; nonce: number } | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsWorkspace = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!settingsOpen) return;
    const opener = document.activeElement;
    settingsWorkspace.current?.focus();
    return () => { if (opener instanceof HTMLElement && opener.isConnected) opener.focus(); };
  }, [settingsOpen]);
  const [helpOpen, setHelpOpen] = useState(false);
  const [searchMapContext, setSearchMapContext] = useState("");
  const [searchDrawerDestination, setSearchDrawerDestination] = useState<ResourceDrawerDestination>("details");
  const [searchDrawerItem, setSearchDrawerItem] = useState<ApiDataplaneSearchItem | null>(null);
  useEffect(() => {
    if (searchDrawerDestination === "resource-map" && searchMapContext !== activeContext) setSearchDrawerItem(null);
  }, [activeContext, searchDrawerDestination, searchMapContext]);
  const [searchFocusRequest, setSearchFocusRequest] = useState<GlobalSearchFocusRequest>({ nonce: 0, query: "" });
  const [viewDescriptorRevision, setViewDescriptorRevision] = useState(0);


  // load from localStorage once
  const [appState, setAppState] = useState(() => loadState());
  const {
    namespace, namespaces, nsLimited, namespaceLoading, namespaceError, namespacesListPath,
    onSelectNamespace, onOpenNamespaceSelector, retryNamespaces,
    invalidateNamespaceInventory, resetNamespaceInventory, prepareNamespaceInventory,
  } = useNamespaceInventory({
    token, activeContext, ready: bootstrapPhase === "ready", contextSwitching, appState, setAppState,
    onInventory: setHistoryInventory,
    recentLimit: settings.dataplane.global.namespaceEnrichment.recentLimit,
    favouriteLimit: settings.dataplane.global.namespaceEnrichment.favouriteLimit,
  });
  useEffect(() => () => { ++contextGeneration.current; }, []);

  useEffect(() => {
    setApiDefaultContext(activeContext);
  }, [activeContext]);

  useEffect(() => {
    let cancelled = false;
    void apiGet<ApiViewResourcesResponse>("/api/view/resources", token, { useDefaultContext: false })
      .then((response) => {
        if (cancelled) return;
        if (applyViewResourceDescriptors(response)) {
          setViewDescriptorRevision((revision) => revision + 1);
        }
      })
      .catch(() => {
        // Local resource metadata remains the fallback when an older backend does not expose descriptors.
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  const recentNamespaces = appState.recentNamespacesByContext?.[activeContext] || [];

  useEffect(() => {
    setPerformanceDiagnosticsContext({
      activeContext,
      activeNamespace: namespace,
      activeSection: section,
      activityPanelOpen: appState.activityPanelOpen,
      dataplaneProfile: settings.dataplane.global.profile,
      settingsOpen,
      namespaceCount: namespaces.length,
    });
  }, [
    activeContext,
    appState.activityPanelOpen,
    namespace,
    namespaces.length,
    section,
    settings.dataplane.global.profile,
    settings.appearance.performanceDiagnosticsEnabled,
    settingsOpen,
  ]);

  // persist on change
  useEffect(() => {
    saveState(appState);
  }, [appState]);

  const favourites = useMemo(() => appState.favouriteNamespacesByContext[activeContext] || [],
    [activeContext, appState.favouriteNamespacesByContext]);

  const handleActivityPanelOpenChange = useCallback((activityPanelOpen: boolean) => {
    setAppState((s) => (s.activityPanelOpen === activityPanelOpen ? s : { ...s, activityPanelOpen }));
  }, []);

  const handleActivityPanelHeightChange = useCallback((activityPanelHeightPx: number) => {
    setAppState((s) => (
      s.activityPanelHeightPx === activityPanelHeightPx ? s : { ...s, activityPanelHeightPx }
    ));
  }, []);

  useEffect(() => {
    if (!lastRecoveryShownAt) return;
    if (lastRecoveryShownAt === lastRecoverySeenAt) return;
    setLastRecoverySeenAt(lastRecoveryShownAt);
    setRecoveryOpen(true);
  }, [lastRecoverySeenAt, lastRecoveryShownAt]);

  useBackendStatusPolling({
    token,
    activeContext,
    backendHealth,
    pageVisible,
    retryNonce,
    settingsOpen,
  });

  // initial bootstrap
  useEffect(() => {
    let cancelled = false;
    const generation = ++contextGeneration.current;
    invalidateNamespaceInventory();
    const current = () => !cancelled && generation === contextGeneration.current;
    (async () => {
      // Retry may select a different context. Retire all previous context inventory
      // before releasing the shell, including restriction/error state.
      resetNamespaceInventory();
      setBootstrapPhase("contexts");
      setBootstrapError("");
      setBootstrapDetail({ contexts: "Reading configured kubeconfig files" });
      // 1) contexts
      const ctxRes = await apiGet<ApiContextsResponse>("/api/contexts", token);
      if (!current()) return;
      const ctxs = ctxRes.contexts || [];
      setContexts(ctxs);
      setKubeconfigInfo(ctxRes.kubeconfig || null);

      if (ctxs.length === 0) {
        setActiveContext("");
        resetNamespaceInventory(true);
        setBootstrapDetail({ contexts: "No contexts were found in the configured kubeconfig files" });
        setBootstrapPhase("no-context");
        return;
      }

      const stateCtx = appState.activeContext;
      const ctxExists = stateCtx && ctxs.some((c) => c.name === stateCtx);
      const activeFromBackend = ctxRes.active && ctxs.some((c) => c.name === ctxRes.active) ? ctxRes.active : "";
      const chosen = ctxExists
        ? ctxs.find((c) => c.name === stateCtx)
        : ctxs.find((c) => c.name === activeFromBackend) || ctxs[0];
      const chosenCtx = chosen?.name || ctxRes.active || "";
      const optimisticNamespace =
        chosenCtx === appState.activeContext
          ? optimisticNamespaceForContext(appState, chosenCtx, chosen?.namespace, appState.activeNamespace)
          : optimisticNamespaceForContext(appState, chosenCtx, chosen?.namespace);

      if (chosenCtx) {
        setBootstrapPhase("context");
        setBootstrapDetail((d) => ({ ...d, context: `Selecting ${chosenCtx}` }));
        await apiPost("/api/context/select", token, { name: chosenCtx });
      }
      if (!current()) return;
      setActiveContext(chosenCtx);
      setSection(appState.activeSection || "pods");

      // 2) local cache migration status
      setBootstrapPhase("migration");
      const migrationPhase = ctxRes.cacheMigration?.phase || "idle";
      const migrationDetail =
        migrationPhase === "running"
          ? "Checking local cache state"
          : migrationPhase === "failed"
            ? "Local cache migration failed, cache persistence disabled"
            : ctxRes.cacheMigration?.applied
              ? `Upgraded local cache schema to v${ctxRes.cacheMigration?.toVersion || "?"}`
              : "Local cache schema is up to date";
      setBootstrapDetail((d) => ({ ...d, migration: migrationDetail }));

      // Context selection is the shell gate. Namespace inventory/cache warmup is
      // independent and must not keep navigation behind the startup modal.
      prepareNamespaceInventory(appState, optimisticNamespace);
      setAppState((s) => ({ ...s, activeContext: chosenCtx, activeNamespace: optimisticNamespace }));
      setBootstrapPhase("ready");
    })().catch((err) => {
      if (!current()) return;
      const message = String((err as Error | undefined)?.message || err || "Startup failed");
      setBootstrapError(message);
      setBootstrapPhase("error");
      console.error(err);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bootstrapNonce]);

  async function onSelectContext(name: string, preferredNamespace?: string) {
    if (!name || name === activeContext || contextSwitching) return false;
    const selected = contexts.find((c) => c.name === name);
    const preferred = preferredNamespace || optimisticNamespaceForContext(appState, name, selected?.namespace);
    const generation = ++contextGeneration.current;
    invalidateNamespaceInventory();
    setContextSwitching(true);
    setBootstrapError("");
    try {
      await apiPost("/api/context/select", token, { name });
      if (generation !== contextGeneration.current) return false;
      prepareNamespaceInventory(appState, preferred);
      setActiveContext(name);
      setAppState((s) => ({ ...s, activeContext: name, activeNamespace: preferred }));
      setBootstrapPhase("ready");
      return true;
    } catch (err) {
      if (generation !== contextGeneration.current) return false;
      const message = String((err as Error | undefined)?.message || err || "Context switch failed");
      setBootstrapError(message);
      setBootstrapPhase("error");
      return false;
    } finally {
      if (generation === contextGeneration.current) setContextSwitching(false);
    }
  }

  function onToggleFavourite(ns: string) {
    if (!activeContext) return;
    setAppState((s) => toggleFavouriteNamespace(s, activeContext, ns));
  }

  function onSelectSection(sec: Section) {
    cancelPendingViewNavigation();
    setSettingsOpen(false);
    setSection(sec);
    setAppState((s) => recordRecentSection({ ...s, activeSection: sec }, sec, settings.appearance.recentMenuLimit));
  }

  const cancelPendingViewNavigation = useViewNavigation({
    activeContext, onSelectContext, onSelectNamespace, onSelectSection,
  });

  function onToggleSidebarGroup(groupId: string) {
    setAppState((s) => {
      const nextCollapsed = !s.sidebarCollapsedGroups?.[groupId];
      return setSidebarGroupCollapsed(s, groupId, nextCollapsed);
    });
  }

  function onOpenSearchResult(item: ApiDataplaneSearchItem) {
    setSearchDrawerDestination("details");
    const targetSection = dataplaneSearchSectionByKind[item.kind];
    if (targetSection) {
      dispatchApplyFocusedResourceView({
        context: item.cluster,
        namespace: item.kind === "namespaces" ? undefined : item.namespace,
        resource: targetSection,
        filter: item.name,
        label: item.name,
        source: "search",
      });
    } else {
      if (item.namespace) onSelectNamespace(item.namespace);
      if (item.kind === "namespaces") onSelectNamespace(item.name);
    }
    setSettingsOpen(false);
    setSearchDrawerItem(item);
  }

  const startupMode = bootstrapPhase === "no-context" ? "no-context" : bootstrapPhase === "error" ? "error" : "loading";
  const startupMessage =
    bootstrapPhase === "no-context"
      ? "kview is running, but it did not find any Kubernetes context to select."
      : bootstrapPhase === "error"
        ? bootstrapError || "Startup did not complete."
        : "Preparing the active cluster view. Cached data may appear first while live snapshots refresh.";
  const resourcesOpen = !helpOpen;

  return (
    <LocalTerminalProvider key={token}>
    <ActiveContextProvider value={activeContext}>
      <SignalMemoryProvider
        token={token}
        activeContext={activeContext}
        onOpenSnapshot={(snapshot: InvestigationSnapshot) => {
          const ref = snapshot.primaryResource;
          onOpenSearchResult({
            cluster: snapshot.context || activeContext,
            kind: ref.kind,
            namespace: ref.namespace,
            name: ref.name,
            signalSeverity: snapshot.signal?.severity,
            signalCount: 1,
            needsAttention: snapshot.triageState !== "resolved" && snapshot.triageState !== "ignored",
            matchReason: "saved investigation",
          });
        }}
      >
      <QuickSignalExclusionProvider token={token}>
      <MutationProvider>
        <KeyboardProvider
          settingsOpen={settingsOpen || helpOpen}
          keyboardSettings={settings.keyboard}
          onFocusGlobalSearch={(query = "") => {
            setSearchFocusRequest((prev) => ({ nonce: prev.nonce + 1, query }));
          }}
          onSelectSection={onSelectSection}
          onOpenSettings={() => setSettingsOpen(true)}
        >
          <DataplaneSettingsSync token={token} />
          <Box
          sx={{
            display: "flex",
            height: "100dvh",
            maxHeight: "100dvh",
            backgroundColor: "var(--bg-primary)",
            color: "var(--text-primary)",
            pt: 8,
            overflow: "hidden",
          }}
        >
          <CssBaseline />
          <OutreachDialog ready={outreachReady && resourcesOpen && !settingsOpen} />
          <StartupDialog
            open={resourcesOpen && !settingsOpen && bootstrapPhase !== "ready"}
            mode={startupMode}
            message={startupMessage}
            steps={startupSteps(bootstrapPhase, bootstrapDetail)}
            kubeconfig={kubeconfigInfo}
            onRetry={() => setBootstrapNonce((n) => n + 1)}
          />
          <AppBar position="fixed" sx={{ zIndex: 1201 }}>
            <Toolbar sx={{ position: "relative" }}>
              <HeaderLogo seasonal={settings.appearance.seasonalLogosEnabled} />
              <Typography variant="h6" noWrap component="div">
                {helpOpen ? "kview — Help" : `kview — ${activeContext || "no context"}`}
              </Typography>
              {resourcesOpen && !settingsOpen ? (
                <Box
                  sx={{
                    position: "absolute",
                    left: "50%",
                    top: "50%",
                    transform: "translate(-50%, -50%)",
                    zIndex: 1,
                  }}
                >
                  <GlobalSearchInput
                    token={token}
                    activeContext={activeContext}
                    activeNamespace={namespace}
                    activeScope={isClusterScopedSection(section) ? "cluster" : "namespaced"}
                    disabled={health === "unhealthy" || !activeContext}
                    focusRequest={searchFocusRequest}
                    namespaces={namespaces}
                    contexts={contexts.map((ctx) => ctx.name)}
                    onSelectSection={onSelectSection}
                    onSelectNamespace={onSelectNamespace}
                    onSelectContext={(name) => {
                      void onSelectContext(name);
                    }}
                    onOpenResource={onOpenSearchResult}
                    onOpenResourceMap={(item) => {
                      setSettingsOpen(false);
                      setSearchMapContext(activeContext);
                      setSearchDrawerDestination("resource-map");
                      setSearchDrawerItem(item);
                    }}
                    onOpenSettings={() => setSettingsOpen(true)}
                  />
                </Box>
              ) : null}
              <Box sx={{ flexGrow: 1 }} />
              {outreachReady && activeContext ? <ClusterDetailsButton context={activeContext} token={token} /> : null}
              <HelpSelector
                open={helpOpen}
                onToggle={() => {
                  setSettingsOpen(false);
                  setHelpOpen((v) => !v);
                }}
              />
              <LocalTerminalMenu context={activeContext} namespace={namespace} disabled={!outreachReady}
                onReveal={() => { setSettingsOpen(false); setHelpOpen(false); }} />
              <AppIconButton tooltip="Settings" label="Settings" aria-expanded={settingsOpen} data-testid="settings-toggle" color="inherit" onClick={() => setSettingsOpen(true)}>
                <ConstructionIcon fontSize="small" />
              </AppIconButton>
              <ThemeSelector />
            </Toolbar>
          </AppBar>

          <Box sx={{ display: settingsOpen ? "none" : "contents" }}>
          {resourcesOpen ? (
            <Sidebar
              key={viewDescriptorRevision}
              contexts={contexts}
              activeContext={activeContext}
              onSelectContext={onSelectContext}
              namespaces={namespaces}
              namespace={namespace}
              onSelectNamespace={onSelectNamespace}
              onOpenNamespaceSelector={onOpenNamespaceSelector}
              nsLimited={nsLimited}
              namespaceInventoryUnavailable={namespaces.length === 0 && (namespaceLoading || !!namespaceError)}
              favourites={favourites}
              recentNamespaces={recentNamespaces}
              recentSections={appState.recentSections || []}
              collapsedGroups={appState.sidebarCollapsedGroups || {}}
              smartNamespaceSorting={settings.appearance.smartNamespaceSorting}
              recentMenuEnabled={settings.appearance.recentMenuEnabled}
              recentMenuLimit={settings.appearance.recentMenuLimit}
              onToggleFavourite={onToggleFavourite}
              onToggleGroup={onToggleSidebarGroup}
              section={section}
              onSelectSection={onSelectSection}
              token={token}
              buildVersion={backendVersion}
              releaseChecksEnabled={settings.appearance.releaseChecksEnabled}
            />
          ) : null}

          <Box
            component="main"
            sx={{
              flexGrow: 1,
              minWidth: 0,
              minHeight: 0,
              position: "relative",
              zIndex: helpOpen ? 1300 : "auto",
              pb: helpOpen ? 0 : "var(--bottom-panel-offset, 32px)",
              backgroundColor: "var(--bg-primary)",
              color: "var(--text-primary)",
              display: "flex",
              flexDirection: "column",
              overflow: "hidden",
            }}
          >
            <ConnectionBanner />
            {bootstrapPhase === "ready" && namespaceLoading ? (
              <Alert severity="info" role="status">Loading namespaces and dataplane cache in the background. You can keep navigating.</Alert>
            ) : null}
            {bootstrapPhase === "ready" && !namespaceLoading && (namespaceError || namespaces.length === 0) ? (
              <Alert severity={namespaceError ? "warning" : "info"} action={
                <AppIconButton tooltip="Retry namespaces" label="Retry namespaces" onClick={retryNamespaces}>
                  <RefreshIcon fontSize="small" />
                </AppIconButton>
              }>
                {namespaceError || (nsLimited ? "Namespace listing is restricted. Use a known namespace." : "No namespaces returned. Choose another context or retry.")}
              </Alert>
            ) : null}
            {/* Single bounded main column: children fill width/height; dashboard scrolls here; tables scroll inside Paper/DataGrid */}
            <Box className="kview-main-content" sx={{ flex: 1, minHeight: 0, overflow: "hidden" }}>
              {helpOpen ? (
                <React.Suspense fallback={<Box sx={{ flex: 1, minHeight: 0 }} />}>
                  <HelpView onClose={() => setHelpOpen(false)} />
                </React.Suspense>
              ) : null}
              {resourcesOpen ? (
                <React.Suspense fallback={<Box sx={{ flex: 1, minHeight: 0 }} />}>
                  {section === "dashboard" ? (
                    <DashboardView
                      token={token}
                      historySelection={{ favouriteNamespaces: appState.favouriteNamespacesByContext[activeContext] || [], recentNamespaces, namespaceInventory: historyInventory }}
                      favouriteNamespaces={
                        settings.appearance.dashboardFavouriteNamespaceFilters ? favourites : []
                      }
                      recentNamespaces={
                        settings.appearance.dashboardRecentNamespaceFilters ? recentNamespaces : []
                      }
                      onNavigate={(sec, ns) => {
                        onSelectNamespace(ns);
                        onSelectSection(sec as Section);
                      }}
                    />
                  ) : null}
                  {section === "nodes" ? <NodesTable token={token} /> : null}
                  {section === "namespaces" ? (
                    <NamespacesTable
                      token={token}
                      listApiPath={namespacesListPath}
                      favourites={favourites}
                      recentNamespaces={recentNamespaces}
                      smartNamespaceSorting={settings.appearance.smartNamespaceSorting}
                      onToggleFavourite={onToggleFavourite}
                      onNavigate={(sec, ns, filter) => {
                        onSelectNamespace(ns);
                        if (sec === "customresources" && filter) {
                          setCustomResourcesFilterIntent((prev) => ({ value: filter, nonce: (prev?.nonce || 0) + 1 }));
                        }
                        onSelectSection(sec as Section);
                      }}
                    />
                  ) : null}
                  {section === "pods" && namespace ? <PodsTable token={token} namespace={namespace} /> : null}
                  {section === "deployments" && namespace ? (
                    <DeploymentsTable token={token} namespace={namespace} />
                  ) : null}
                  {section === "daemonsets" && namespace ? (
                    <DaemonSetsTable token={token} namespace={namespace} />
                  ) : null}
                  {section === "statefulsets" && namespace ? (
                    <StatefulSetsTable token={token} namespace={namespace} />
                  ) : null}
                  {section === "replicasets" && namespace ? (
                    <ReplicaSetsTable token={token} namespace={namespace} />
                  ) : null}
                  {section === "jobs" && namespace ? <JobsTable token={token} namespace={namespace} /> : null}
                  {section === "cronjobs" && namespace ? <CronJobsTable token={token} namespace={namespace} /> : null}
                  {section === "horizontalpodautoscalers" && namespace ? (
                    <HorizontalPodAutoscalersTable token={token} namespace={namespace} />
                  ) : null}
                  {section === "services" && namespace ? <ServicesTable token={token} namespace={namespace} /> : null}
                  {section === "ingresses" && namespace ? <IngressesTable token={token} namespace={namespace} /> : null}
                  {section === "networkpolicies" && namespace ? (
                    <NetworkPoliciesTable token={token} namespace={namespace} />
                  ) : null}
                  {section === "configmaps" && namespace ? <ConfigMapsTable token={token} namespace={namespace} /> : null}
                  {section === "secrets" && namespace ? <SecretsTable token={token} namespace={namespace} /> : null}
                  {section === "serviceaccounts" && namespace ? (
                    <ServiceAccountsTable token={token} namespace={namespace} />
                  ) : null}
                  {section === "roles" && namespace ? <RolesTable token={token} namespace={namespace} /> : null}
                  {section === "rolebindings" && namespace ? <RoleBindingsTable token={token} namespace={namespace} /> : null}
                  {section === "clusterroles" ? <ClusterRolesTable token={token} /> : null}
                  {section === "clusterrolebindings" ? <ClusterRoleBindingsTable token={token} /> : null}
                  {section === "poddisruptionbudgets" && namespace ? <BudgetTable token={token} namespace={namespace} /> : null}
                  {section === "apiservices" || section === "validatingwebhookconfigurations" || section === "mutatingwebhookconfigurations" ? <ControlPlaneTable key={section} resource={section} token={token} /> : null}
                  {section === "storageclasses" || section === "volumeattachments" ? <StorageTable key={section} resource={section} token={token} /> : null}
                  {section === "persistentvolumes" ? <PersistentVolumesTable token={token} /> : null}
                  {section === "persistentvolumeclaims" && namespace ? (
                    <PersistentVolumeClaimsTable token={token} namespace={namespace} />
                  ) : null}
                  {section === "resourcequotas" && namespace ? (
                    <ResourceQuotasTable token={token} namespace={namespace} />
                  ) : null}
                  {section === "limitranges" && namespace ? (
                    <LimitRangesTable token={token} namespace={namespace} />
                  ) : null}
                  {section === "customresourcedefinitions" ? (
                    <CustomResourceDefinitionsTable token={token} namespace={namespace} />
                  ) : null}
                  {section === "customresources" && namespace ? (
                    <CustomResourcesTable
                      token={token}
                      namespace={namespace}
                      filterIntent={customResourcesFilterIntent}
                      onFilterIntentApplied={(nonce) => {
                        setCustomResourcesFilterIntent((prev) => (prev?.nonce === nonce ? null : prev));
                      }}
                    />
                  ) : null}
                  {section === "clusterresources" ? (
                    <ClusterCustomResourcesTable token={token} />
                  ) : null}
                  {section === "helm" && namespace ? (
                    <HelmReleasesTable token={token} namespace={namespace} />
                  ) : null}
                  {section === "helmcharts" ? <HelmChartsTable token={token} /> : null}
                </React.Suspense>
              ) : null}
            </Box>
          </Box>
          </Box>
          {settingsOpen && (
            <Box component="main" aria-label="Settings" tabIndex={-1} ref={settingsWorkspace} sx={{ display: "flex", flex: 1, minWidth: 0, minHeight: 0, overflow: "hidden" }}>
              <React.Suspense fallback={<Box sx={{ flex: 1, minHeight: 0 }} />}>
                <SettingsView
                  token={token}
                  contexts={contexts}
                  namespaces={namespaces}
                  activeContext={activeContext}
                  activeNamespace={namespace}
                  appState={appState}
                  setAppState={setAppState}
                  onImportAppState={(state) => {
                    cancelPendingViewNavigation();
                    setAppState({ ...state, activeSection: state.activeSection || section });
                    // Reuse startup's authenticated context/namespace validation and
                    // routing, not just persistence while the mounted shell stays stale.
                    setBootstrapNonce((value) => value + 1);
                  }}
                  onClose={() => setSettingsOpen(false)}
                />
              </React.Suspense>
            </Box>
          )}
          <Snackbar
            open={recoveryOpen}
            autoHideDuration={3000}
            onClose={() => setRecoveryOpen(false)}
            anchorOrigin={{ vertical: "top", horizontal: "center" }}
          >
            <Alert severity="success" variant="filled" onClose={() => setRecoveryOpen(false)}>
              Connection restored
            </Alert>
          </Snackbar>
          <Box sx={{ display: settingsOpen ? "none" : "contents" }}>
          <ActivityPanel
            token={token}
            covered={helpOpen || settingsOpen}
            initialOpen={appState.activityPanelOpen ?? true}
            initialHeight={appState.activityPanelHeightPx}
            onOpenChange={handleActivityPanelOpenChange}
            onHeightChange={handleActivityPanelHeightChange}
          />
          </Box>
          <DataplaneSearchDrawer
            token={token}
            item={searchDrawerDestination === "resource-map" && searchMapContext !== activeContext ? null : searchDrawerItem}
            destination={searchDrawerDestination}
            onClose={() => setSearchDrawerItem(null)}
            onNavigate={(sec, ns) => {
              onSelectNamespace(ns);
              onSelectSection(sec as Section);
            }}
          />
        </Box>
        </KeyboardProvider>
      </MutationProvider>
      </QuickSignalExclusionProvider>
      </SignalMemoryProvider>
    </ActiveContextProvider>
    </LocalTerminalProvider>
  );
}

export function DataplaneSettingsSync({ token }: { token: string }) {
  const { settings } = useUserSettings();
  const activeContext = useActiveContext();
  const lastSweepWarmKeyRef = useRef<string>("");
  // Mount-local only: a new app/backend session must still receive its bundle.
  const configSyncRef = useRef<{ inFlight: Promise<void> | null; syncedKey: string | null }>({
    inFlight: null,
    syncedKey: null,
  });
  const dashboardRefreshSec = settings.appearance.dashboardRefreshSec;
  const dataplaneSettings = settings.dataplane;
  const dataplaneBundle = useMemo(
    () => buildDataplaneBundleForSync(dataplaneSettings, dashboardRefreshSec),
    [dashboardRefreshSec, dataplaneSettings],
  );
  const effectiveDataplane = useMemo(
    () => dataplaneSettingsForContext(dataplaneSettings, activeContext),
    [activeContext, dataplaneSettings],
  );

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (cancelled) return;
      void (async () => {
          const sync = configSyncRef.current;
          // Cleanup retires queued work, not server mutations. Wait for the
          // current POST before applying only the latest still-mounted intent.
          while (sync.inFlight) {
            await sync.inFlight.catch(() => {});
            if (cancelled) return;
          }
          // Context selects effective sweep policy, not the full config payload.
          // Include credentials so a success under an old token cannot suppress
          // a new identity's sync. Failed writes are never remembered as synced.
          const key = JSON.stringify([token, dataplaneBundle]);
          if (sync.syncedKey !== key) {
            sync.syncedKey = null;
            const request = apiPost("/api/dataplane/config", token, dataplaneBundle).then(() => {
              sync.syncedKey = key;
            });
            sync.inFlight = request;
            try {
              await request;
            } finally {
              sync.inFlight = null;
            }
          }
          if (cancelled) return;
          dispatchSignalExclusionsChanged();
          const sweep = effectiveDataplane.namespaceEnrichment.sweep;
          const warmKey = effectiveDataplane.namespaceEnrichment.enabled && sweep.enabled
            ? [
                activeContext,
                effectiveDataplane.profile,
                sweep.maxNamespacesPerCycle,
                sweep.maxNamespacesPerHour,
                sweep.minReenrichIntervalMinutes,
                sweep.includeSystemNamespaces,
                effectiveDataplane.namespaceEnrichment.warmResourceKinds.join(","),
              ].join(":")
            : "";
          if (!activeContext || !warmKey || warmKey === lastSweepWarmKeyRef.current || cancelled) {
            if (!warmKey) lastSweepWarmKeyRef.current = "";
            return;
          }
          lastSweepWarmKeyRef.current = warmKey;
          apiGetWithContext<ApiNamespacesListResponse>("/api/namespaces", token, activeContext).catch(() => {
            /* Sweep warm-up is best-effort; connection banner handles backend failures. */
          });
      })()
        .catch(() => {
          /* Settings sync is best-effort; connection banner handles backend failures. */
        });
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [activeContext, dataplaneBundle, effectiveDataplane, token]);
  return null;
}

function HelpSelector({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <AppIconButton tooltip={open ? "Return to resources" : "Help"} label={open ? "Return to resources" : "Help"} color="inherit" onClick={onToggle}>
      <HelpOutlineIcon fontSize="small" />
    </AppIconButton>
  );
}

function ThemeSelector() {
  const { mode, setMode } = useThemeMode();
  const icon =
    mode === "light" ? <Brightness7Icon fontSize="small" /> : mode === "dark" ? <DarkModeIcon fontSize="small" /> : <BrightnessAutoIcon fontSize="small" />;
  const nextMode = mode === "light" ? "dark" : mode === "dark" ? "system" : "light";
  const title = mode === "light" ? "Theme: Light" : mode === "dark" ? "Theme: Dark" : "Theme: System";

  return (
    <AppIconButton
      tooltip={`${title}. Click to switch to ${nextMode}.`}
      label={title}
      color="inherit"
      onClick={() => {
        setMode(nextMode);
      }}
    >
      {icon}
    </AppIconButton>
  );
}

export default function App() {
  return (
    <ThemeProvider>
      <UserSettingsProvider>
        <AppInner />
      </UserSettingsProvider>
    </ThemeProvider>
  );
}
