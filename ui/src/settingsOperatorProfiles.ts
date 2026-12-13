import type { KviewUserSettingsV2, OperatorProfileDefinition, OperatorProfileSnapshot, OperatorProfilesSettings } from "./settings";

function cloneSettingsValue<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function defaultOperatorProfilesSettings(): OperatorProfilesSettings {
  return {
    activeProfileId: "",
    definitions: [],
  };
}

// The settings parser owns recursive validation of the snapshot payload.
type NormalizeSnapshot = (input: unknown) => OperatorProfileSnapshot | null;

function normalizeOperatorProfileDefinition(input: unknown, fallbackId: string, normalizeSnapshot: NormalizeSnapshot): OperatorProfileDefinition | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const raw = input as Partial<OperatorProfileDefinition>;
  const name = typeof raw.name === "string" ? normalizeOperatorProfileName(raw.name) : "";
  const snapshot = normalizeSnapshot(raw.snapshot);
  if (!name || !snapshot) return null;
  const createdAt = typeof raw.createdAt === "number" && Number.isFinite(raw.createdAt) && raw.createdAt > 0
    ? Math.floor(raw.createdAt)
    : Date.now();
  const updatedAt = typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt) && raw.updatedAt > 0
    ? Math.floor(raw.updatedAt)
    : createdAt;
  return {
    id: typeof raw.id === "string" && raw.id.trim() ? raw.id.trim().slice(0, 96) : fallbackId,
    name,
    description: typeof raw.description === "string" ? raw.description.trim().slice(0, 280) : "",
    snapshot,
    createdAt,
    updatedAt,
  };
}

export function normalizeOperatorProfilesSettings(input: unknown, normalizeSnapshot: NormalizeSnapshot): OperatorProfilesSettings {
  const defaults = defaultOperatorProfilesSettings();
  if (!input || typeof input !== "object" || Array.isArray(input)) return defaults;
  const raw = input as Partial<OperatorProfilesSettings>;
  const seen = new Set<string>();
  const definitions: OperatorProfileDefinition[] = [];
  (Array.isArray(raw.definitions) ? raw.definitions : []).forEach((definition, index) => {
    const normalized = normalizeOperatorProfileDefinition(definition, `profile-${index + 1}`, normalizeSnapshot);
    if (!normalized || seen.has(normalized.id)) return;
    seen.add(normalized.id);
    definitions.push(normalized);
  });
  const activeProfileId = typeof raw.activeProfileId === "string" && seen.has(raw.activeProfileId)
    ? raw.activeProfileId
    : "";
  return {
    activeProfileId,
    definitions: definitions.slice(0, 25),
  };
}

function normalizeOperatorProfileName(input: string): string {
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
