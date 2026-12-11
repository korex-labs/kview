import { Box, CssBaseline } from "@mui/material";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ActiveContextProvider } from "../../src/activeContext";
import { apiGet, apiGetWithContext, setApiDefaultContext } from "../../src/api";
import { DashboardCaptureCopyProvider } from "../../src/components/resources/dashboard/dashboardCaptureCopy";
import DashboardView from "../../src/components/resources/dashboard/DashboardView";
import type { NamespaceInventory } from "../../src/components/resources/dashboard/signalTrends";
import { UserSettingsProvider, useUserSettings } from "../../src/settingsContext";
import { loadState } from "../../src/state";
import { ThemeProvider } from "../../src/theme/ThemeProvider";
import type { ApiContextsResponse, ApiNamespacesListResponse } from "../../src/types/api";
import "../../src/styles/theme.css";

// Only the launcher's local route handler receives this inert browser marker.
const token = "preview";

function Panels({ context }: { context: string }) {
  const { settings } = useUserSettings();
  const [state] = useState(loadState);
  const favourites = state.favouriteNamespacesByContext[context] || [];
  const recent = state.recentNamespacesByContext?.[context] || [];
  const [inventory, setInventory] = useState<NamespaceInventory>();
  useEffect(() => {
    const controller = new AbortController();
    void apiGetWithContext<ApiNamespacesListResponse>("/api/namespaces", token, context, { signal: controller.signal })
      .then(({ items }) => {
        if (!controller.signal.aborted && Array.isArray(items)) setInventory({ context, token, items });
      }).catch(() => { /* Missing inventory is not an observed empty list. */ });
    return () => controller.abort();
  }, [context]);
  return <Box component="main" sx={{ height: "100%", display: "flex" }}>
    <DashboardView token={token}
      favouriteNamespaces={settings.appearance.dashboardFavouriteNamespaceFilters ? favourites : []}
      recentNamespaces={settings.appearance.dashboardRecentNamespaceFilters ? recent : []}
      historySelection={{ favouriteNamespaces: favourites, recentNamespaces: recent, namespaceInventory: inventory }} />
  </Box>;
}

const root = createRoot(document.getElementById("root")!);
async function mount() {
  const { active, contexts } = await apiGet<ApiContextsResponse>("/api/contexts", token);
  if (!active || contexts?.length !== 1 || contexts[0].name !== active) throw Error();
  setApiDefaultContext(active);
  root.render(<ThemeProvider><CssBaseline /><UserSettingsProvider><ActiveContextProvider value={active}>
    <DashboardCaptureCopyProvider value={true}>
      <Panels context={active} />
    </DashboardCaptureCopyProvider>
  </ActiveContextProvider></UserSettingsProvider></ThemeProvider>);
}
void mount().catch(() => root.render(<main role="alert">Dashboard context unavailable.</main>));
