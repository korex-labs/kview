// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addDashboardSignalViewProfile,
  dashboardSignalViewSnapshotsEqual,
  dashboardSignalViewSnapshot,
  DASHBOARD_SIGNAL_VIEW_PROFILES_KEY,
  defaultDashboardSignalViewName,
  loadDashboardSignalViewInitialState,
  loadDashboardSignalViewProfiles,
  normalizeDashboardSignalViewProfiles,
  removeDashboardSignalViewProfile,
  saveDashboardSignalViewProfiles,
  updateDashboardSignalViewProfile,
  type DashboardSignalViewProfilesState,
} from "./dashboardProfiles";
import { normalizeSignalFilters, selectDashboardSignalFilter } from "./dashboardSignalFilters";
import { applyViewResourceDescriptors, resetViewResourceDescriptorsForTest } from "./utils/k8sResources";

const snapshot = {
  signalFilter: "severity:high,namespace:prod",
  signalFilters: ["severity:high", "namespace:prod"],
  signalsQuery: "api",
  signalsSort: "last_seen_desc",
  signalsRowsPerPage: 25,
};

afterEach(() => {
  window.localStorage.clear();
  resetViewResourceDescriptorsForTest();
  vi.restoreAllMocks();
});

describe("dashboard signal view profiles", () => {
  it("normalizes snapshots", () => {
    expect(dashboardSignalViewSnapshot({
      signalFilter: "",
      signalFilters: ["", "tag:prod", "tag:prod"],
      signalsQuery: " x ".repeat(200),
      signalsSort: "",
      signalsRowsPerPage: 999,
    })).toMatchObject({
      signalFilter: "tag:prod",
      signalFilters: ["tag:prod"],
      signalsSort: "priority",
      signalsRowsPerPage: 10,
    });
  });

  it("toggles direct filters without mixing in top or derived modes", () => {
    const pod = selectDashboardSignalFilter(["derived:nodes"], "kind:Pod", true);
    const kinds = selectDashboardSignalFilter(pod, "kind:Job", true);
    expect(kinds).toEqual(["kind:Pod", "kind:Job"]);
    expect(selectDashboardSignalFilter(kinds, "kind:Job", true)).toEqual(pod);
    expect(selectDashboardSignalFilter(pod, "kind:Pod", true)).toEqual(["all"]);
    for (const source of ["top", "newest", "derived:helm", "high"]) {
      expect(selectDashboardSignalFilter([source], "all", true)).toEqual(["all"]);
    }
    expect(selectDashboardSignalFilter(["all"], "kind:Pod", true)).toEqual(pod);
    expect(normalizeSignalFilters(undefined, "all")).toEqual(["all"]);
    expect(selectDashboardSignalFilter(kinds, "top", true)).toEqual(["top"]);
    expect(selectDashboardSignalFilter(kinds, "derived:helm", true)).toEqual(["derived:helm"]);
    expect(selectDashboardSignalFilter(kinds, "high", false)).toEqual(["high"]);
  });

  it("restores legacy CSV and compares selections independently of click order", () => {
    expect(normalizeSignalFilters(undefined, "top,high, kind:Job,high")).toEqual(["high", "kind:Job"]);
    const reordered = [...snapshot.signalFilters].reverse();
    expect(dashboardSignalViewSnapshotsEqual(snapshot, {
      ...snapshot, signalFilters: reordered, signalFilter: reordered.join(","),
    })).toBe(true);
  });

  it("adds, updates, and removes profiles", () => {
    vi.spyOn(Math, "random").mockReturnValue(0.123456);
    const added = addDashboardSignalViewProfile({ activeProfileId: "", definitions: [] }, " Prod incidents ", snapshot, 100);
    const profile = added.definitions[0];

    expect(profile).toMatchObject({
      id: "dashboard-view-100-4fzyo8",
      name: "Prod incidents",
      snapshot,
      createdAt: 100,
      updatedAt: 100,
    });
    expect(added.activeProfileId).toBe(profile.id);

    const updated = updateDashboardSignalViewProfile(added, profile.id, {
      ...snapshot,
      signalFilter: "newest",
      signalFilters: ["newest"],
    }, 200, " Latest incidents ");
    expect(updated.activeProfileId).toBe(profile.id);
    expect(updated.definitions[0].name).toBe("Latest incidents");
    expect(updated.definitions[0].updatedAt).toBe(200);
    expect(updated.definitions[0].snapshot.signalFilters).toEqual(["newest"]);

    expect(removeDashboardSignalViewProfile(updated, profile.id)).toEqual({ activeProfileId: "", definitions: [] });
  });

  it("loads and saves local profiles defensively", () => {
    const state: DashboardSignalViewProfilesState = {
      activeProfileId: "prod",
      definitions: [
        {
          id: "prod",
          name: "Prod",
          snapshot,
          createdAt: 10,
          updatedAt: 20,
        },
      ],
    };

    saveDashboardSignalViewProfiles(state);

    expect(JSON.parse(window.localStorage.getItem(DASHBOARD_SIGNAL_VIEW_PROFILES_KEY) || "{}")).toMatchObject(state);
    expect(loadDashboardSignalViewProfiles()).toEqual(state);
  });

  it("uses the active profile snapshot as the initial dashboard signal view", () => {
    const state: DashboardSignalViewProfilesState = {
      activeProfileId: "prod",
      definitions: [
        {
          id: "prod",
          name: "Prod",
          snapshot,
          createdAt: 10,
          updatedAt: 20,
        },
      ],
    };
    saveDashboardSignalViewProfiles(state);

    expect(loadDashboardSignalViewInitialState()).toEqual({
      profiles: state,
      snapshot,
    });
  });

  it("uses descriptor-owned signal view naming and drift fields", () => {
    applyViewResourceDescriptors({
      dashboard: {
        signalViews: {
          enabled: true,
          namePrefix: "Triage view",
          state: ["filters"],
        },
      },
    });

    expect(defaultDashboardSignalViewName()).toBe("Triage view");
    expect(dashboardSignalViewSnapshotsEqual(snapshot, {
      ...snapshot,
      signalsQuery: "changed",
      signalsSort: "severity_desc",
      signalsRowsPerPage: 100,
    })).toBe(true);
    expect(dashboardSignalViewSnapshotsEqual(snapshot, {
      ...snapshot,
      signalFilters: ["severity:high"],
    })).toBe(false);
  });

  it("drops invalid imports and inactive ids", () => {
    expect(normalizeDashboardSignalViewProfiles({
      activeProfileId: "missing",
      definitions: [
        {
          id: "ok",
          name: " Ok ",
          snapshot: {
            signalFilter: "tag:prod",
            signalFilters: ["tag:prod", "severity:high"],
            signalsQuery: "payments",
            signalsSort: "severity",
            signalsRowsPerPage: 50,
          },
          createdAt: 10,
          updatedAt: 20,
        },
        {
          id: "bad",
          name: "",
          snapshot: {},
        },
      ],
    })).toEqual({
      activeProfileId: "",
      definitions: [
        {
          id: "ok",
          name: "Ok",
          snapshot: {
            signalFilter: "tag:prod,severity:high",
            signalFilters: ["tag:prod", "severity:high"],
            signalsQuery: "payments",
            signalsSort: "severity",
            signalsRowsPerPage: 50,
          },
          createdAt: 10,
          updatedAt: 20,
        },
      ],
    });
  });
});
