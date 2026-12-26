import { randomBytes } from "node:crypto";
import type { WorkerConfig } from "./config.js";
import type { GitHub, Job } from "./github.js";
import type { Sandbox, SandboxHost } from "./incus.js";
import {
  denyReason,
  isFork,
  matchesLabels,
  runnerLabels,
  type Policy,
} from "./policy.js";

import { ALL_ENABLED, type Choices } from "./switches.js";

export type ControllerConfig = Policy & {
  label: string;
  maxAgeMs: number;
  idleMs: number;
};

export type Worker = { cfg: WorkerConfig; host: SandboxHost };

export type Log = (message: string) => void;

/** What the last pass saw of a worker. */
export type WorkerStatus = {
  cfg: WorkerConfig;
  /** False when the user switched this worker off. */
  enabled: boolean;
  online: boolean;
  lastSeenAt: number | null;
  /** Sandboxes on the worker, including ones being created. */
  used: number;
  backoffUntil: number;
};

/** Told about every pass; keeps job history for telemetry. */
export interface Recorder {
  /** Runs to look up again, because a job in them has not been seen to end. */
  openRuns(): number[];
  jobs(seen: { job: Job; worker: string | null; denied: string | null }[]): void;
}

type Creating = { worker: WorkerState; done: Promise<void> };
type Placed = Sandbox & { worker: WorkerState };

class WorkerState {
  readonly labels: string[];
  online = false;
  lastSeenAt: number | null = null;
  used = 0;
  failures = 0;
  backoffUntil = 0;
  /** While offline, when to try again. */
  probeAfter = 0;

  constructor(
    readonly cfg: WorkerConfig,
    readonly host: SandboxHost,
    label: string,
  ) {
    this.labels = runnerLabels(label, cfg.arch);
  }
}

const MAX_BACKOFF_MS = 10 * 60_000;
/** An offline worker can take seconds to time out, so do not ask every pass. */
const OFFLINE_RETRY_MS = 30_000;

/**
 * Keeps one idle runner ready for each queued job, spread over the workers.
 *
 * Each pass compares what GitHub and Incus report and corrects the difference,
 * so a lost webhook or a restart only delays the correction. GitHub gives a job
 * to any idle runner whose labels fit, so no sandbox is tied to a job in
 * advance. A worker that does not answer is skipped until it does.
 */
export class Controller {
  private readonly workers: WorkerState[];
  private readonly creating = new Map<string, Creating>();
  private readonly deniedJobs = new Set<number>();
  /** Worker of every sandbox seen, so a job can be traced after it ended. */
  private readonly workerOf = new Map<string, string>();
  private hintedRuns = new Set<number>();
  private forkWaiting = false;
  private active: Promise<void> | null = null;
  private again = false;
  private stopped = false;

  constructor(
    private readonly cfg: ControllerConfig,
    private readonly github: GitHub,
    workers: Worker[],
    private readonly recorder: Recorder | null = null,
    private readonly choices: Choices = ALL_ENABLED,
    private readonly log: Log = console.log,
    private readonly now: () => number = Date.now,
  ) {
    this.workers = workers.map((w) => new WorkerState(w.cfg, w.host, cfg.label));
  }

  /** Ask for a pass. `runId` is a run to look at even if it already ended. */
  kick(runId?: number): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (runId !== undefined) this.hintedRuns.add(runId);
    this.again = true;
    this.active ??= this.loop().finally(() => {
      this.active = null;
    });
    return this.active;
  }

  /** Wait for the current pass and any sandbox still being created. */
  async settle(): Promise<void> {
    while (this.active || this.creating.size > 0) {
      await this.active;
      await Promise.all([...this.creating.values()].map((c) => c.done));
    }
  }

  stop(): void {
    this.stopped = true;
  }

  status(): WorkerStatus[] {
    return this.workers.map((w) => ({
      cfg: w.cfg,
      enabled: this.enabled(w),
      online: w.online,
      lastSeenAt: w.lastSeenAt,
      used: w.used,
      backoffUntil: w.backoffUntil,
    }));
  }

  private enabled(worker: WorkerState): boolean {
    return this.choices.enabled(worker.cfg.name);
  }

  /** True when some worker could run a job with these labels. */
  accepts(labels: string[]): boolean {
    return this.workers.some((w) =>
      matchesLabels(labels, w.labels, this.cfg.label),
    );
  }

  private async loop(): Promise<void> {
    while (this.again && !this.stopped) {
      this.again = false;
      try {
        await this.pass();
      } catch (err) {
        this.log(`pass failed: ${message(err)}`);
      }
    }
  }

  private async pass(): Promise<void> {
    const now = this.now();
    // Fixed before listing: a create that finishes during this pass is missing
    // from the list, and must still count as one runner.
    const creating = new Map(this.creating);
    let boxes = (await this.listAll(now)).filter((b) => !creating.has(b.name));

    // These rules need no GitHub, so sandboxes are removed during an outage too.
    boxes = await this.destroyWhere(boxes, (box) => {
      if (now - box.createdAt > this.cfg.maxAgeMs) return "too old";
      if (box.status === "Stopped") return "stopped";
      if (box.runnerId === null) return "creation was interrupted";
      return null;
    });
    this.countUsed(boxes, creating);

    const jobs = await this.fetchJobs();
    const jobOf = new Map<string, Job>();
    for (const job of jobs) if (job.runnerName) jobOf.set(job.runnerName, job);
    boxes = await this.destroyWhere(boxes, (box) => {
      const job = jobOf.get(box.name);
      if (!job) return null;
      if (job.status === "completed") return "job finished";
      const denied = denyReason(job.run, this.cfg);
      return denied ? `job ${job.id} is not allowed: ${denied}` : null;
    });

    const gone = new Set<string>();
    let idle: Placed[] = [];
    for (const box of boxes) {
      if (jobOf.has(box.name)) continue;
      const runner = await this.github.getRunner(box.runnerId!);
      if (!runner) gone.add(box.name);
      else if (!runner.busy) idle.push(box);
    }
    boxes = await this.destroyWhere(boxes, (box) =>
      gone.has(box.name) ? "runner is gone" : null,
    );

    const queued = jobs.filter((job) => this.mayRun(job));
    // GitHub would give a waiting fork job the next idle runner. Offer none.
    const forkWaiting = jobs.some(
      (job) =>
        job.status === "queued" &&
        isFork(job.run, this.cfg.repo) &&
        this.accepts(job.labels),
    );
    if (forkWaiting && !this.forkWaiting) {
      this.log("on hold: a fork job is waiting for our label");
    }
    this.forkWaiting = forkWaiting;

    // Pair queued jobs with runners that exist or are on their way.
    idle.sort((a, b) => a.createdAt - b.createdAt);
    const unwanted = idle.filter(
      (b) => now - b.createdAt > this.cfg.idleMs || !this.enabled(b.worker),
    );
    idle = idle.filter((b) => !unwanted.includes(b));
    const offers = [
      // One being created on a worker that was switched off will be dropped.
      ...[...creating.values()]
        .filter((c) => this.enabled(c.worker))
        .map((c) => ({ worker: c.worker, box: null })),
      ...idle.map((box) => ({ worker: box.worker, box })),
    ];
    // Jobs that fit the fewest workers choose first.
    const choices = (job: Job) =>
      this.workers.filter((w) => matchesLabels(job.labels, w.labels, this.cfg.label));
    const unmet: Job[] = [];
    for (const job of [...queued].sort((a, b) => choices(a).length - choices(b).length)) {
      const at = this.forkWaiting
        ? -1
        : offers.findIndex((o) => choices(job).includes(o.worker));
      if (at >= 0) offers.splice(at, 1);
      else unmet.push(job);
    }
    for (const box of [...unwanted, ...offers.flatMap((o) => o.box ?? [])]) {
      if (await this.retire(box)) boxes = boxes.filter((b) => b !== box);
    }

    this.countUsed(boxes, creating);
    if (this.forkWaiting) return;
    for (const job of unmet) {
      const worker = this.pick(choices(job), now);
      if (worker) this.startCreate(worker);
    }
  }

  /** Sandboxes of every worker that answers. */
  private async listAll(now: number): Promise<Placed[]> {
    const lists = await Promise.all(
      this.workers.map(async (worker) => {
        if (!worker.online && now < worker.probeAfter) return [];
        try {
          const found = await worker.host.list();
          if (!worker.online && worker.lastSeenAt !== null) {
            this.log(`${worker.cfg.name}: back online`);
          }
          worker.online = true;
          worker.lastSeenAt = now;
          return found.map((box) => ({ ...box, worker }));
        } catch (err) {
          if (worker.online || worker.lastSeenAt === null) {
            this.log(`${worker.cfg.name}: offline: ${message(err)}`);
          }
          worker.online = false;
          worker.probeAfter = now + OFFLINE_RETRY_MS;
          return [];
        }
      }),
    );
    const boxes = lists.flat();
    for (const box of boxes) this.remember(box.name, box.worker);
    return boxes;
  }

  private remember(name: string, worker: WorkerState): void {
    this.workerOf.delete(name);
    this.workerOf.set(name, worker.cfg.name);
    if (this.workerOf.size > 1_000) {
      this.workerOf.delete(this.workerOf.keys().next().value!);
    }
  }

  private async fetchJobs(): Promise<Job[]> {
    const hints = this.hintedRuns;
    this.hintedRuns = new Set();
    let jobs: Job[];
    try {
      jobs = await this.github.jobs([
        ...new Set([...hints, ...(this.recorder?.openRuns() ?? [])]),
      ]);
    } catch (err) {
      for (const id of hints) this.hintedRuns.add(id);
      throw err;
    }
    this.recorder?.jobs(
      jobs
        .filter((job) => this.accepts(job.labels))
        .map((job) => ({
          job,
          worker: (job.runnerName && this.workerOf.get(job.runnerName)) || null,
          denied: denyReason(job.run, this.cfg),
        })),
    );
    return jobs;
  }

  private mayRun(job: Job): boolean {
    if (job.status !== "queued" || !this.accepts(job.labels)) return false;
    const denied = denyReason(job.run, this.cfg);
    if (denied && !this.deniedJobs.has(job.id)) {
      this.deniedJobs.add(job.id);
      this.log(`job ${job.id} gets no sandbox: ${denied}`);
    }
    return denied === null;
  }

  private countUsed(boxes: Placed[], creating: Map<string, Creating>): void {
    for (const w of this.workers) {
      w.used =
        boxes.filter((b) => b.worker === w).length +
        [...creating.values()].filter((c) => c.worker === w).length;
    }
  }

  /**
   * The preferred worker if it can take a sandbox now, else the one with the
   * most free slots; the first listed on a tie.
   */
  private pick(candidates: WorkerState[], now: number): WorkerState | null {
    const preferred = this.choices.preferred();
    let best: WorkerState | null = null;
    for (const w of candidates) {
      if (!this.enabled(w) || !w.online) continue;
      if (now < w.backoffUntil || w.used >= w.cfg.slots) continue;
      if (w.cfg.name === preferred) return w;
      if (!best || w.cfg.slots - w.used > best.cfg.slots - best.used) best = w;
    }
    return best;
  }

  private startCreate(worker: WorkerState): void {
    const name = `ci-${randomBytes(4).toString("hex")}`;
    worker.used += 1;
    this.remember(name, worker);
    const done = this.create(worker, name).then(() => {
      this.creating.delete(name);
      // After a failure this worker is backing off, so another one is tried.
      void this.kick();
    });
    this.creating.set(name, { worker, done });
  }

  private async create(worker: WorkerState, name: string): Promise<void> {
    const startedAt = this.now();
    const tag = `${worker.cfg.name}/${name}`;
    let runnerId: number | null = null;
    try {
      await worker.host.create(name, startedAt);
      await worker.host.waitReady(name);
      if (await this.dropped(worker, name, null)) return;
      const runner = await this.github.createJitRunner(name, worker.labels);
      runnerId = runner.id;
      await worker.host.setRunnerId(name, runner.id);
      if (await this.dropped(worker, name, runner.id)) return;
      await worker.host.startRunner(name, runner.jitConfig);
      worker.failures = 0;
      this.log(`${tag}: runner started after ${this.now() - startedAt} ms`);
    } catch (err) {
      const delay = Math.min(15_000 * 2 ** worker.failures, MAX_BACKOFF_MS);
      worker.failures += 1;
      worker.backoffUntil = this.now() + delay;
      this.log(`${tag}: create failed: ${message(err)}`);
      await this.destroy(worker, name, runnerId, "create failed");
    }
  }

  /** Destroy a sandbox being created if it must no longer get a job. */
  private async dropped(
    worker: WorkerState,
    name: string,
    runnerId: number | null,
  ): Promise<boolean> {
    let why: string;
    if (this.forkWaiting) why = "a fork job is waiting";
    else if (!this.enabled(worker)) why = "worker was disabled";
    else return false;
    await this.destroy(worker, name, runnerId, why);
    return true;
  }

  /** Remove an idle runner. GitHub refuses if it has just taken a job. */
  private async retire(box: Placed): Promise<boolean> {
    if (!(await this.github.removeRunner(box.runnerId!))) return false;
    return this.destroy(box.worker, box.name, null, "not needed");
  }

  /** Destroy the sandboxes that `reason` names; returns the ones that remain. */
  private async destroyWhere(
    boxes: Placed[],
    reason: (box: Placed) => string | null,
  ): Promise<Placed[]> {
    const kept = await Promise.all(
      boxes.map(async (box) => {
        const why = reason(box);
        if (why === null) return true;
        return !(await this.destroy(box.worker, box.name, box.runnerId, why));
      }),
    );
    return boxes.filter((_, i) => kept[i]);
  }

  /** One that could not be destroyed still counts, and is retried next pass. */
  private async destroy(
    worker: WorkerState,
    name: string,
    runnerId: number | null,
    why: string,
  ): Promise<boolean> {
    let destroyed = true;
    try {
      await worker.host.destroy(name);
      this.log(`${worker.cfg.name}/${name}: destroyed (${why})`);
    } catch (err) {
      destroyed = false;
      this.log(`${worker.cfg.name}/${name}: destroy failed: ${message(err)}`);
    }
    if (runnerId !== null) {
      // GitHub drops finished runners itself, so a failure here is harmless.
      await this.github.removeRunner(runnerId).catch(() => false);
    }
    return destroyed;
  }
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
