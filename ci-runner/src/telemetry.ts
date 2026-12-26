import { readFileSync, renameSync, writeFileSync } from "node:fs";
import type { Recorder, WorkerStatus } from "./controller.js";
import type { Job } from "./github.js";
import type { HostLoad, SandboxHost } from "./incus.js";

/** Format documented in .agents/CI/TELEMETRY.md. Raise on a breaking change. */
const SCHEMA = 1;
const MAX_JOBS = 200;
const MAX_SAMPLES = 240;

type Sample = { at: string; cpu_percent: number; memory_bytes: number };

type JobRecord = {
  id: number;
  name: string;
  run_id: number;
  run_attempt: number;
  url: string;
  workflow: string;
  event: string;
  branch: string | null;
  sha: string;
  status: string;
  result: string | null;
  denied_reason: string | null;
  worker: string | null;
  runner: string | null;
  queued_at: string;
  started_at: string | null;
  completed_at: string | null;
  samples: Sample[];
};

export type WorkerSource = {
  status: () => WorkerStatus[];
  hosts: Map<string, SandboxHost>;
};

function seconds(from: string | null, to: string | null): number | null {
  if (!from || !to) return null;
  return Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 1000));
}

export class Telemetry implements Recorder {
  private readonly records = new Map<number, JobRecord>();
  private readonly loads = new Map<string, HostLoad>();
  private readonly lastCpu = new Map<number, { at: number; ns: number }>();

  constructor(
    private readonly file: string | null = null,
    private readonly now: () => number = Date.now,
    private readonly log: (message: string) => void = console.log,
  ) {
    if (!file) return;
    try {
      const saved = JSON.parse(readFileSync(file, "utf8")) as {
        schema: number;
        jobs: JobRecord[];
      };
      if (saved.schema !== SCHEMA) return;
      for (const record of saved.jobs) this.records.set(record.id, record);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        this.log("telemetry: history file is unreadable, starting empty");
      }
    }
  }

  openRuns(): number[] {
    return [...this.records.values()]
      .filter((r) => r.status !== "completed")
      .map((r) => r.run_id);
  }

  jobs(seen: { job: Job; worker: string | null; denied: string | null }[]): void {
    const ids = new Set(seen.map((s) => s.job.id));
    // GitHub no longer has the run, so the job can never be seen to end.
    for (const [id, r] of this.records) {
      if (r.status !== "completed" && !ids.has(id)) this.records.delete(id);
    }
    for (const { job, worker, denied } of seen) {
      const old = this.records.get(job.id);
      const started = job.status !== "queued";
      this.records.set(job.id, {
        id: job.id,
        name: job.name,
        run_id: job.run.id,
        run_attempt: job.attempt,
        url: job.url,
        workflow: job.run.path,
        event: job.run.event,
        branch: job.branch,
        sha: job.sha,
        status: job.status,
        result: job.conclusion,
        denied_reason: denied,
        worker: worker ?? old?.worker ?? null,
        runner: job.runnerName,
        queued_at: job.createdAt,
        started_at: started && job.runnerName ? job.startedAt : null,
        completed_at: job.completedAt,
        samples: old?.samples ?? [],
      });
      if (job.status === "completed") this.lastCpu.delete(job.id);
    }
    const newest = [...this.records.values()].sort((a, b) => b.id - a.id);
    for (const record of newest.slice(MAX_JOBS)) this.records.delete(record.id);
    this.save();
  }

  /** Read worker load, and CPU and memory of every running job. */
  async sample(source: WorkerSource): Promise<void> {
    const online = source.status().filter((w) => w.online);
    const names = new Set(online.map((w) => w.cfg.name));
    const loads = online.map(async ({ cfg }) => {
      this.loads.set(cfg.name, await source.hosts.get(cfg.name)!.load());
    });
    const jobs = [...this.records.values()]
      .filter((r) => r.status === "in_progress" && r.runner && names.has(r.worker ?? ""))
      .map(async (r) => {
        const use = await source.hosts.get(r.worker!)!.usage(r.runner!);
        const at = this.now();
        const last = this.lastCpu.get(r.id);
        this.lastCpu.set(r.id, { at, ns: use.cpuNs });
        // CPU use is a difference, so the first reading only sets the start.
        if (!last || at <= last.at || use.cpuNs < last.ns) return;
        // `jobs()` may have replaced the record meanwhile, but keeps the array.
        r.samples.push({
          at: new Date(at).toISOString(),
          cpu_percent: round((use.cpuNs - last.ns) / ((at - last.at) * 1e4)),
          memory_bytes: use.memoryBytes,
        });
        if (r.samples.length > MAX_SAMPLES) r.samples.shift();
      });
    // A sandbox can vanish between the pass and the reading. Skip it.
    await Promise.allSettled([...loads, ...jobs]);
  }

  overview(workers: WorkerStatus[], preferred: string | null): unknown {
    const records = [...this.records.values()];
    return {
      schema: SCHEMA,
      generated_at: new Date(this.now()).toISOString(),
      preferred,
      workers: workers.map((w) => {
        const load = this.loads.get(w.cfg.name);
        return {
          name: w.cfg.name,
          arch: w.cfg.arch,
          isolation: w.cfg.isolation,
          enabled: w.enabled,
          online: w.online,
          last_seen_at: w.lastSeenAt && new Date(w.lastSeenAt).toISOString(),
          paused_until:
            w.backoffUntil > this.now()
              ? new Date(w.backoffUntil).toISOString()
              : null,
          slots: {
            total: w.cfg.slots,
            used: w.online ? w.used : null,
            free: w.online ? Math.max(0, w.cfg.slots - w.used) : 0,
          },
          // Old readings would look current, so an offline worker has none.
          load:
            w.online && load
              ? {
                  cpus: load.cpus,
                  load_1m: load.load1,
                  memory_total_bytes: load.memoryTotalBytes,
                  memory_used_bytes: load.memoryUsedBytes,
                }
              : null,
        };
      }),
      counts: {
        queued: records.filter((r) => r.status === "queued" && !r.denied_reason).length,
        running: records.filter((r) => r.status === "in_progress").length,
        denied: records.filter((r) => r.status === "queued" && r.denied_reason).length,
      },
    };
  }

  /** Newest first, without samples. */
  list(limit: number): unknown {
    const newest = [...this.records.values()].sort((a, b) => b.id - a.id);
    return {
      schema: SCHEMA,
      generated_at: new Date(this.now()).toISOString(),
      jobs: newest.slice(0, limit).map((r) => this.summary(r)),
    };
  }

  one(id: number): unknown | null {
    const record = this.records.get(id);
    if (!record) return null;
    return {
      schema: SCHEMA,
      generated_at: new Date(this.now()).toISOString(),
      job: { ...this.summary(record), samples: record.samples },
    };
  }

  private summary(record: JobRecord) {
    const { samples, ...rest } = record;
    const now = new Date(this.now()).toISOString();
    const cpu = samples.map((s) => s.cpu_percent);
    return {
      ...rest,
      queue_seconds: seconds(record.queued_at, record.started_at ?? record.completed_at ?? now),
      duration_seconds: seconds(record.started_at, record.completed_at ?? now),
      usage: samples.length
        ? {
            samples: samples.length,
            cpu_percent_avg: round(cpu.reduce((a, b) => a + b, 0) / cpu.length),
            cpu_percent_max: Math.max(...cpu),
            memory_bytes_max: Math.max(...samples.map((s) => s.memory_bytes)),
          }
        : null,
    };
  }

  private save(): void {
    if (!this.file) return;
    try {
      const jobs = [...this.records.values()];
      writeFileSync(`${this.file}.tmp`, JSON.stringify({ schema: SCHEMA, jobs }));
      renameSync(`${this.file}.tmp`, this.file);
    } catch {
      this.log("telemetry: could not write the history file");
    }
  }
}

function round(n: number): number {
  return Math.round(n * 10) / 10;
}
