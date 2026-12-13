import type { KviewUserSettingsV2, OperatorProfileDefinition, OperatorProfileSnapshot } from "./settings";

function cloneSettingsValue<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function normalizeOperatorProfileName(input: string): string {
  return input.trim().replace(/\s+/g, " ").slice(0, 64);
}

function newOperatorProfileId(): string {
  return `profile-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function operatorProfileSnapshotFromSettings(settings: KviewUserSettingsV2): OperatorProfileSnapshot {
  return cloneSettingsValue({
    appearance: settings.appearance,
    smartFilters: settings.smartFilters,
    resourceTags: settings.resourceTags,
    resourceMacros: settings.resourceMacros,
    dynamicLinks: settings.dynamicLinks,
    savedViews: settings.savedViews,
    customCommands: settings.customCommands,
    customActions: settings.customActions,
    keyboard: settings.keyboard,
    podDebug: settings.podDebug,
    logs: settings.logs,
    history: settings.history,
    dataplane: settings.dataplane,
  });
}

export function addOperatorProfile(
  settings: KviewUserSettingsV2,
  input: { name: string; description?: string; now?: number },
): KviewUserSettingsV2 {
  const name = normalizeOperatorProfileName(input.name);
  if (!name) return settings;
  const now = typeof input.now === "number" && Number.isFinite(input.now) ? Math.floor(input.now) : Date.now();
  const id = newOperatorProfileId();
  const definition: OperatorProfileDefinition = {
    id,
    name,
    description: typeof input.description === "string" ? input.description.trim().slice(0, 280) : "",
    snapshot: operatorProfileSnapshotFromSettings(settings),
    createdAt: now,
    updatedAt: now,
  };
  return {
    ...settings,
    operatorProfiles: {
      activeProfileId: id,
      definitions: [...settings.operatorProfiles.definitions, definition].slice(-25),
    },
  };
}

export function updateOperatorProfileSnapshot(
  settings: KviewUserSettingsV2,
  profileId: string,
  now = Date.now(),
): KviewUserSettingsV2 {
  if (!settings.operatorProfiles.definitions.some((definition) => definition.id === profileId)) return settings;
  const definitions = settings.operatorProfiles.definitions.map((definition) =>
    definition.id === profileId
      ? {
          ...definition,
          snapshot: operatorProfileSnapshotFromSettings(settings),
          updatedAt: Math.floor(now),
        }
      : definition,
  );
  return {
    ...settings,
    operatorProfiles: {
      activeProfileId: profileId,
      definitions,
    },
  };
}

export function applyOperatorProfile(settings: KviewUserSettingsV2, profileId: string): KviewUserSettingsV2 {
  const profile = settings.operatorProfiles.definitions.find((definition) => definition.id === profileId);
  if (!profile) return settings;
  return {
    v: 2,
    ...cloneSettingsValue(profile.snapshot),
    operatorProfiles: {
      ...settings.operatorProfiles,
      activeProfileId: profileId,
    },
  };
}

export function removeOperatorProfile(settings: KviewUserSettingsV2, profileId: string): KviewUserSettingsV2 {
  const definitions = settings.operatorProfiles.definitions.filter((definition) => definition.id !== profileId);
  return {
    ...settings,
    operatorProfiles: {
      activeProfileId: settings.operatorProfiles.activeProfileId === profileId ? "" : settings.operatorProfiles.activeProfileId,
      definitions,
    },
  };
}
