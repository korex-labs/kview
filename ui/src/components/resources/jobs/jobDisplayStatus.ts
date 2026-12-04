type JobState = {
  status?: string;
  listStatus?: string;
  active: number;
};

type Condition = { type: string; status: string };

export function jobDisplayStatus(job: JobState, conditions?: Condition[]) {
  if (conditions?.some(c => c.type === "Failed" && c.status === "True")) return "Failed";
  if (conditions?.some(c => c.type === "Complete" && c.status === "True")) return "Complete";
  const status = job.listStatus || job.status;
  // Lists have projected status only. When conditions are available, a failed
  // attempt (including older summaries reporting Failed) is not terminal proof.
  if (status && !(conditions && status === "Failed")) return status;
  return job.active > 0 ? "Running" : "Unknown";
}
