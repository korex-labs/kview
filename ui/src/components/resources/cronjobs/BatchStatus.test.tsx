// @vitest-environment jsdom
import React from "react";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { apiGetWithContext } from "../../../api";
import CronJobsTable from "./CronJobsTable";
import JobsTable from "../jobs/JobsTable";
import { jobDisplayStatus } from "../jobs/jobDisplayStatus";

vi.mock("../../../api", async importOriginal => ({ ...await importOriginal<typeof import("../../../api")>(), apiGetWithContext: vi.fn() }));
vi.mock("./CronJobDrawer", () => ({ default: () => null }));
vi.mock("../jobs/JobDrawer", () => ({ default: () => null }));

type Row = { name: string; failed?: number };
vi.mock("../../shared/ResourceListPage", () => ({
  default: function TestList({ columns, fetchRows }: {
    columns: { field: string; renderCell?: (p: { row: Row }) => React.ReactNode }[];
    fetchRows: (context: string) => Promise<{ rows: Row[] }>;
  }) {
    const [rows, setRows] = React.useState<Row[]>([]);
    React.useEffect(() => { void fetchRows("fixture-context").then(result => setRows(result.rows)); }, [fetchRows]);
    return rows.map(row => <div key={row.name}>{columns.find(c => c.field === "listStatus")?.renderCell?.({ row })}{row.failed}</div>);
  },
}));

afterEach(() => { cleanup(); vi.clearAllMocks(); });

it("renders verified, active and suspended statuses without inferring a block from age", async () => {
  const base = { suspend: false, active: 1, namespace: "fixture", lastScheduleTime: 1, listStatus: "Active" };
  const scheduleBlock = { jobName: "run", jobUID: "uid", jobStartedAt: 100, missedScheduleAt: 200 };
  vi.mocked(apiGetWithContext).mockResolvedValue({ items: [
    { ...base, name: "verified", scheduleBlock }, { ...base, name: "ordinary" },
    { ...base, name: "multiple", active: 2 }, { ...base, name: "paused", suspend: true, scheduleBlock },
  ] });
  render(<CronJobsTable namespace="fixture" token="token" />);
  expect(await screen.findByText("Schedule overdue")).toBeTruthy();
  for (const label of ["Active · 1 Job", "Active · 2 Jobs", "Suspended"]) expect(screen.getByText(label)).toBeTruthy();
  expect(apiGetWithContext).toHaveBeenCalledTimes(1);
});

it("renders the running Job fallback without discarding its failed count", async () => {
  vi.mocked(apiGetWithContext).mockResolvedValue({ items: [{ name: "retry", namespace: "fixture", active: 1, failed: 2 }] });
  render(<JobsTable namespace="fixture" token="token" />);
  expect(await screen.findByText("Running")).toBeTruthy();
  expect(screen.getByText("2")).toBeTruthy();
  expect(screen.queryByText("Failed")).toBeNull();
});

it("uses terminal conditions rather than a legacy failed-attempt summary", () => {
  const legacy = { status: "Failed", active: 1, failed: 2 };
  expect(jobDisplayStatus(legacy, [{ type: "Failed", status: "False" }])).toBe("Running");
  expect(jobDisplayStatus({ ...legacy, active: 0 }, [])).toBe("Unknown");
  expect(jobDisplayStatus(legacy, [{ type: "Complete", status: "True" }])).toBe("Complete");
  expect(jobDisplayStatus(legacy, [{ type: "Failed", status: "True" }])).toBe("Failed");
});
