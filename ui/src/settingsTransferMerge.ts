import type {
  DataplaneContextOverrideSettings,
  DataplaneSettings,
  DynamicLinksSettings,
  KviewUserSettingsV2,
  ResourceMacrosSettings,
  ResourceTagsSettings,
  SettingsTransferBundleV1,
  SettingsTransferMergeStrategy,
  SettingsTransferSection,
} from "./settings";
import type { AppStateV1 } from "./state";

// Merge only selected sections. The caller owns validation of the resulting settings.
export function mergeSettingsTransferSections(input: {
  settings: KviewUserSettingsV2;
  appState: AppStateV1;
  bundle: SettingsTransferBundleV1;
  sections: SettingsTransferSection[];
  strategy: SettingsTransferMergeStrategy;
}): { settings: KviewUserSettingsV2; appState: AppStateV1 } {
  const selected = new Set(input.sections);
  let nextSettings = input.settings;
  let nextAppState = input.appState;
  if (selected.has("smartFilters") && input.bundle.sections.smartFilters) {
    nextSettings = mergeSettingsSection(nextSettings, "smartFilters", input.bundle.sections.smartFilters, input.strategy);
  }
  if (selected.has("resourceTags") && input.bundle.sections.resourceTags) {
    nextSettings = mergeSettingsSection(nextSettings, "resourceTags", input.bundle.sections.resourceTags, input.strategy);
  }
  if (selected.has("resourceMacros") && input.bundle.sections.resourceMacros) {
    nextSettings = mergeSettingsSection(nextSettings, "resourceMacros", input.bundle.sections.resourceMacros, input.strategy);
  }
  if (selected.has("dynamicLinks") && input.bundle.sections.dynamicLinks) {
    nextSettings = mergeSettingsSection(nextSettings, "dynamicLinks", input.bundle.sections.dynamicLinks, input.strategy);
  }
  if (selected.has("customCommands") && input.bundle.sections.customCommands) {
    nextSettings = mergeSettingsSection(nextSettings, "customCommands", input.bundle.sections.customCommands, input.strategy);
  }
  if (selected.has("keyboard") && input.bundle.sections.keyboard && input.strategy !== "keepMine") {
    nextSettings = { ...nextSettings, keyboard: input.bundle.sections.keyboard };
  }
  if (selected.has("logs") && input.bundle.sections.logs && input.strategy !== "keepMine") {
    nextSettings = { ...nextSettings, logs: input.bundle.sections.logs };
  }
  if (selected.has("podDebug") && input.bundle.sections.podDebug && input.strategy !== "keepMine") {
    nextSettings = { ...nextSettings, podDebug: input.bundle.sections.podDebug };
  }
  if (selected.has("customActions") && input.bundle.sections.customActions) {
    nextSettings = mergeSettingsSection(nextSettings, "customActions", input.bundle.sections.customActions, input.strategy);
  }
  if (selected.has("savedViews") && input.bundle.sections.savedViews) {
    nextSettings = mergeSettingsSection(nextSettings, "savedViews", input.bundle.sections.savedViews, input.strategy);
  }
  if (selected.has("favourites") && input.bundle.sections.favourites) {
    nextAppState = mergeFavouriteNamespaces(nextAppState, input.bundle.sections.favourites, input.strategy);
  }
  if (selected.has("signalSettings") && input.bundle.sections.signalSettings) {
    nextSettings = mergeSignalSettings(nextSettings, input.bundle.sections.signalSettings, input.strategy);
  }
  return { settings: nextSettings, appState: nextAppState };
}

function mergeSettingsSection<K extends "smartFilters" | "resourceTags" | "resourceMacros" | "dynamicLinks" | "customCommands" | "customActions" | "savedViews">(
  settings: KviewUserSettingsV2,
  section: K,
  incoming: KviewUserSettingsV2[K],
  strategy: SettingsTransferMergeStrategy,
): KviewUserSettingsV2 {
  if (strategy === "replaceSections") return { ...settings, [section]: incoming };
  if (section === "resourceTags") {
    return {
      ...settings,
      resourceTags: mergeResourceTags(settings.resourceTags, incoming as ResourceTagsSettings, strategy),
    };
  }
  if (section === "resourceMacros") {
    return {
      ...settings,
      resourceMacros: mergeResourceMacros(settings.resourceMacros, incoming as ResourceMacrosSettings, strategy),
    };
  }
  if (section === "dynamicLinks") {
    return {
      ...settings,
      dynamicLinks: mergeDynamicLinks(settings.dynamicLinks, incoming as DynamicLinksSettings, strategy),
    };
  }
  if (section === "smartFilters") {
    return {
      ...settings,
      smartFilters: {
        minCount: strategy === "useImported" ? (incoming as KviewUserSettingsV2["smartFilters"]).minCount : settings.smartFilters.minCount,
        rules: mergeById(settings.smartFilters.rules, (incoming as KviewUserSettingsV2["smartFilters"]).rules, strategy),
      },
    };
  }
  if (section === "savedViews") {
    return {
      ...settings,
      savedViews: mergeById(settings.savedViews, incoming as KviewUserSettingsV2["savedViews"], strategy).slice(0, 50),
    };
  }
  if (section === "customCommands") {
    return {
      ...settings,
      customCommands: {
        commands: mergeById(settings.customCommands.commands, (incoming as KviewUserSettingsV2["customCommands"]).commands, strategy),
      },
    };
  }
  return {
    ...settings,
    customActions: {
      actions: mergeById(settings.customActions.actions, (incoming as KviewUserSettingsV2["customActions"]).actions, strategy),
    },
  };
}

function mergeResourceMacros(
  current: ResourceMacrosSettings,
  incoming: ResourceMacrosSettings,
  strategy: SettingsTransferMergeStrategy,
): ResourceMacrosSettings {
  if (strategy === "replaceSections") return incoming;
  return {
    enabled: strategy === "useImported" ? incoming.enabled : current.enabled,
    maxResolveDepth: strategy === "useImported" ? incoming.maxResolveDepth : current.maxResolveDepth,
    definitions: mergeById(current.definitions, incoming.definitions, strategy),
    extractors: mergeById(current.extractors, incoming.extractors, strategy),
  };
}

function mergeDynamicLinks(
  current: DynamicLinksSettings,
  incoming: DynamicLinksSettings,
  strategy: SettingsTransferMergeStrategy,
): DynamicLinksSettings {
  if (strategy === "replaceSections") return incoming;
  return {
    enabled: strategy === "useImported" ? incoming.enabled : current.enabled,
    definitions: mergeById(current.definitions, incoming.definitions, strategy),
  };
}

function mergeById<T extends { id: string }>(
  current: T[],
  incoming: T[],
  strategy: SettingsTransferMergeStrategy,
): T[] {
  const byID = new Map(current.map((item) => [item.id, item]));
  for (const item of incoming) {
    if (!byID.has(item.id) || strategy === "useImported") byID.set(item.id, item);
  }
  const importedIDs = new Set(incoming.map((item) => item.id));
  const ordered = current
    .filter((item) => byID.has(item.id))
    .map((item) => byID.get(item.id) || item);
  for (const item of incoming) {
    if (!current.some((existing) => existing.id === item.id) && importedIDs.has(item.id)) ordered.push(item);
  }
  return ordered;
}

function mergeResourceTags(
  current: ResourceTagsSettings,
  incoming: ResourceTagsSettings,
  strategy: SettingsTransferMergeStrategy,
): ResourceTagsSettings {
  if (strategy === "replaceSections") return incoming;
  const assignments = { ...current.assignments };
  for (const [key, value] of Object.entries(incoming.assignments)) {
    if (!assignments[key] || strategy === "useImported") assignments[key] = value;
  }
  return {
    enabled: strategy === "useImported" ? incoming.enabled : current.enabled,
    inheritNamespaceTags: strategy === "useImported" ? incoming.inheritNamespaceTags : current.inheritNamespaceTags,
    quickFiltersEnabled: strategy === "useImported" ? incoming.quickFiltersEnabled : current.quickFiltersEnabled,
    cleanupMissingAssignments: strategy === "useImported" ? incoming.cleanupMissingAssignments : current.cleanupMissingAssignments,
    definitions: mergeById(current.definitions, incoming.definitions, strategy),
    autoTagRules: mergeById(current.autoTagRules, incoming.autoTagRules, strategy),
    assignments,
  };
}

function mergeFavouriteNamespaces(
  current: AppStateV1,
  incoming: Pick<AppStateV1, "favouriteNamespacesByContext">,
  strategy: SettingsTransferMergeStrategy,
): AppStateV1 {
  if (strategy === "replaceSections") {
    return { ...current, favouriteNamespacesByContext: incoming.favouriteNamespacesByContext };
  }
  const next = { ...current.favouriteNamespacesByContext };
  for (const [contextName, namespaces] of Object.entries(incoming.favouriteNamespacesByContext)) {
    if (!next[contextName]) {
      next[contextName] = namespaces;
    } else if (strategy === "useImported") {
      next[contextName] = namespaces;
    } else {
      next[contextName] = Array.from(new Set([...next[contextName], ...namespaces])).sort((a, b) => a.localeCompare(b));
    }
  }
  return { ...current, favouriteNamespacesByContext: next };
}

function mergeSignalSettings(
  settings: KviewUserSettingsV2,
  incoming: NonNullable<SettingsTransferBundleV1["sections"]["signalSettings"]>,
  strategy: SettingsTransferMergeStrategy,
): KviewUserSettingsV2 {
  const contextOverrides = { ...settings.dataplane.contextOverrides };
  if (strategy === "replaceSections") {
    for (const contextName of Object.keys(contextOverrides)) {
      if (contextOverrides[contextName]?.signals) {
        const nextOverride = { ...contextOverrides[contextName] };
        delete nextOverride.signals;
        contextOverrides[contextName] = nextOverride;
      }
    }
  }
  for (const [contextName, signals] of Object.entries(incoming.contextOverrides)) {
    contextOverrides[contextName] = {
      ...(contextOverrides[contextName] || {}),
      signals: strategy === "keepMine"
        ? mergeContextSignals(contextOverrides[contextName]?.signals, signals)
        : signals,
    };
  }
  return {
    ...settings,
    dataplane: {
      ...settings.dataplane,
      global: {
        ...settings.dataplane.global,
        signals: strategy === "keepMine" ? mergeGlobalSignals(settings.dataplane.global.signals, incoming.global) : incoming.global,
      },
      contextOverrides,
    },
  };
}

function mergeGlobalSignals(current: DataplaneSettings["signals"], incoming: DataplaneSettings["signals"]): DataplaneSettings["signals"] {
  return {
    ...current,
    overrides: mergeRecord(current.overrides, incoming.overrides, "keepMine"),
    contextOverrides: mergeRecord(current.contextOverrides, incoming.contextOverrides, "keepMine"),
  };
}

function mergeContextSignals(
  current: DataplaneContextOverrideSettings["signals"] | undefined,
  incoming: NonNullable<DataplaneContextOverrideSettings["signals"]>,
): NonNullable<DataplaneContextOverrideSettings["signals"]> {
  if (!current) return incoming;
  return {
    ...current,
    overrides: mergeRecord(current.overrides || {}, incoming.overrides || {}, "keepMine"),
  };
}

function mergeRecord<T>(
  current: Record<string, T>,
  incoming: Record<string, T>,
  strategy: SettingsTransferMergeStrategy,
): Record<string, T> {
  const next = { ...current };
  for (const [key, value] of Object.entries(incoming)) {
    if (!Object.prototype.hasOwnProperty.call(next, key) || strategy === "useImported") next[key] = value;
  }
  return next;
}
