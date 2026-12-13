import React from "react";
import { Box } from "@mui/material";
import { dataplaneTTLResourceKeys, type DataplaneSettings } from "../../settings";
import { getResourceLabel, type ListResourceKey } from "../../utils/k8sResources";
import SettingsIcon from "./SettingsIcon";
import { SettingField, SettingGrid, SettingRow, SettingSection } from "./shared";

type CacheSettings = Pick<DataplaneSettings, "persistence" | "snapshots">;

type FieldBinding<T> = {
  onChange: (value: T) => void;
  overrideState: "inherited" | "overridden" | undefined;
  onReset: () => void;
};

type Props = {
  dp: CacheSettings;
  patchSection: <K extends keyof CacheSettings>(key: K, patch: Partial<DataplaneSettings[K]>) => void;
  bindNum: (path: string[], update: (value: number) => void) => FieldBinding<string>;
  bindToggle: (path: string[], update: (value: boolean) => void) => FieldBinding<boolean>;
};

export default function DataplaneCacheSettings({ dp, patchSection, bindNum, bindToggle }: Props) {
  return (
    <>
      <SettingSection
        title="Persisted Dataplane Cache"
        icon={<SettingsIcon name="persistence" />}
        hint="Persisted snapshots keep the last observed list data on this device for restart recovery and cached quick access search. Results are stale until refreshed by the cluster."
      >
        <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
          <SettingRow
            label="Persist dataplane snapshots"
            hint="Stores eligible dataplane list snapshots on disk so kview can hydrate the cache on restart."
            checked={dp.persistence.enabled}
            {...bindToggle(["persistence", "enabled"], (v) => patchSection("persistence", { enabled: v }))}
          />
          <SettingRow
            label="Manual refresh bypasses TTL"
            hint="A user-triggered refresh fetches live data even when the cached snapshot is still inside its TTL."
            checked={dp.snapshots.manualRefreshBypassesTtl}
            {...bindToggle(["snapshots", "manualRefreshBypassesTtl"], (v) => patchSection("snapshots", { manualRefreshBypassesTtl: v }))}
          />
          <SettingRow
            label="Invalidate after known mutations"
            hint="Drops affected cached snapshots after kview performs a known mutating action."
            checked={dp.snapshots.invalidateAfterKnownMutations}
            {...bindToggle(["snapshots", "invalidateAfterKnownMutations"], (v) => patchSection("snapshots", { invalidateAfterKnownMutations: v }))}
          />
        </Box>
        <Box sx={{ maxWidth: 240 }}>
          <SettingField
            label="Max persisted age"
            hint="Snapshots older than this age are not hydrated on restart and are removed from the bbolt cache during persistence cleanup."
            type="number"
            unit="h"
            value={dp.persistence.maxAgeHours}
            {...bindNum(["persistence", "maxAgeHours"], (v) => patchSection("persistence", { maxAgeHours: v }))}
          />
        </Box>
      </SettingSection>

      <SettingSection
        title="Snapshot TTLs"
        icon={<SettingsIcon name="ttl" />}
        hint="TTL values control how long cached list snapshots are treated as fresh before dataplane schedules a live refresh. They do not override manual refresh when bypass is enabled."
      >
        <SettingGrid variant="three">
          {dataplaneTTLResourceKeys.map((key) => (
            <SettingField
              key={key}
              label={`${getResourceLabel(key as ListResourceKey)} TTL`}
              type="number"
              unit="s"
              value={dp.snapshots.ttlSec[key]}
              {...bindNum(["snapshots", "ttlSec", key], (v) => patchSection("snapshots", { ttlSec: { ...dp.snapshots.ttlSec, [key]: v } }))}
            />
          ))}
        </SettingGrid>
      </SettingSection>
    </>
  );
}
