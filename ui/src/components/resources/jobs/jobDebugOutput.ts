export type DebugRecord = {
  type: "status" | "event" | "log" | "pod";
  timestamp: number;
  level?: string;
  phase?: string;
  message?: string;
  jobName?: string;
  pod?: string;
  container?: string;
  line?: string;
  eventType?: string;
  reason?: string;
  involvedKind?: string;
  involvedName?: string;
};

const maxRecords = 2048;
const maxBytes = 4 * 1024 * 1024;
const encoder = new TextEncoder();

// Bound the queue before rendering, including when a background tab delays timers.
export class JobDebugOutput {
  private entries: { record: DebugRecord; bytes: number }[] = [];
  private bytes = 0;
  private omitted = false;
  private phase = "";

  push(frame: string) {
    const record = JSON.parse(frame) as DebugRecord;
    const bytes = encoder.encode(frame).byteLength;
    if (record.type === "status") {
      if (record.phase) this.phase = record.phase;
      if (record.reason === "OutputOmitted") this.omitted = true;
    }
    this.entries.push({ record, bytes });
    this.bytes += bytes;
    while (this.entries.length > maxRecords || this.bytes > maxBytes) {
      this.bytes -= this.entries.shift()!.bytes;
      this.omitted = true;
    }
    return record;
  }

  snapshot() {
    return { records: this.entries.map(({ record }) => record), omitted: this.omitted, phase: this.phase };
  }
}
