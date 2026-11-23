export type ScheduleBlock = {
  jobName: string;
  jobUID: string;
  jobStartedAt: number;
  missedScheduleAt: number;
  missedScheduleBy?: boolean;
  podName?: string;
  podUID?: string;
  podReason?: string;
};

export type CronJobState = {
  active: number;
  suspend: boolean;
  scheduleBlock?: ScheduleBlock;
};

export function scheduleOverlapEvidence(row: CronJobState) {
  const block = row.scheduleBlock;
  return !row.suspend && row.active > 0 && block?.jobName && block.jobUID &&
    block.jobStartedAt > 0 && block.missedScheduleAt > 0 ? block : undefined;
}

export function cronJobStatus(row: CronJobState & { listStatus?: string }) {
  if (row.suspend) return "Suspended";
  if (scheduleOverlapEvidence(row)) return "Schedule overdue";
  if (row.active > 0) return `Active · ${row.active} ${row.active === 1 ? "Job" : "Jobs"}`;
  return row.listStatus || "-";
}
