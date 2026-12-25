import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { runPlaybook } from "./ansible.js";
import type { ProvisionerConfig } from "./config.js";
import {
  allocateProxyPort,
  appendHost,
  loadFleet,
  saveFleet,
  writeFleetInventory,
} from "./fleet.js";
import { buildRegistry, getAdapter } from "./providers/registry.js";
import type {
  JobStep,
  JobStepState,
  ProvisionJob,
  SharedJobFields,
} from "./providers/types.js";
import {
  atomicWriteWorkersJson,
  mergeWorkersJson,
  readFingerprintFile,
} from "./workers-merge.js";

type Adapters = ReturnType<typeof buildRegistry>;

const STEPS: JobStep[] = [
  "create",
  "register",
  "base",
  "newt",
  "incus",
  "dashboard_merge",
];

const TF_RESERVED_PORTS = [9443, 9444, 9445];

let mutex: Promise<void> = Promise.resolve();

function withMutex<T>(fn: () => Promise<T>): Promise<T> {
  const run = mutex.then(fn, fn);
  mutex = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function stepStates(): JobStepState[] {
  return STEPS.map((id) => ({ id, status: "pending" as const }));
}

export function createJobRecord(
  provider: string,
  shared: SharedJobFields,
  params: Record<string, unknown>,
): ProvisionJob {
  const now = new Date().toISOString();
  return {
    id: randomUUID(),
    status: "queued",
    provider,
    shared,
    params,
    steps: stepStates(),
    createdAt: now,
    updatedAt: now,
  };
}

export function saveJob(jobsDir: string, job: ProvisionJob): void {
  mkdirSync(jobsDir, { recursive: true });
  writeFileSync(
    join(jobsDir, `${job.id}.json`),
    `${JSON.stringify(job, null, 2)}\n`,
  );
}

export function loadJob(jobsDir: string, id: string): ProvisionJob | null {
  const path = join(jobsDir, `${id}.json`);
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf8")) as ProvisionJob;
}

export function listJobs(jobsDir: string): ProvisionJob[] {
  if (!existsSync(jobsDir)) return [];
  return readdirSync(jobsDir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => JSON.parse(readFileSync(join(jobsDir, f), "utf8")) as ProvisionJob)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function setStep(
  job: ProvisionJob,
  id: JobStep,
  patch: Partial<JobStepState>,
): void {
  const s = job.steps.find((x) => x.id === id);
  if (!s) return;
  Object.assign(s, patch);
  job.updatedAt = new Date().toISOString();
}

export async function runJob(
  cfg: ProvisionerConfig,
  adapters: Adapters,
  job: ProvisionJob,
): Promise<ProvisionJob> {
  return withMutex(async () => {
    job.status = "running";
    job.updatedAt = new Date().toISOString();
    saveJob(cfg.jobsDir, job);

    try {
      const adapter = getAdapter(adapters, job.provider);

      // create
      setStep(job, "create", {
        status: "running",
        startedAt: new Date().toISOString(),
      });
      saveJob(cfg.jobsDir, job);
      const resolved = await adapter.createOrResolve(job.params, job.shared);
      setStep(job, "create", {
        status: adapter.capabilities.create ? "ok" : "skipped",
        finishedAt: new Date().toISOString(),
      });
      saveJob(cfg.jobsDir, job);

      // register
      setStep(job, "register", {
        status: "running",
        startedAt: new Date().toISOString(),
      });
      saveJob(cfg.jobsDir, job);
      const fleet = loadFleet(cfg.fleetPath);
      const { port, next } = allocateProxyPort(fleet, {
        min: cfg.proxyPortMin,
        max: cfg.proxyPortMax,
        reserved: TF_RESERVED_PORTS,
      });
      const machineClass =
        resolved.machineClass ||
        job.shared.machineClass ||
        (job.provider === "bare_metal" ? "bare_metal" : "vps");
      const sshUser = resolved.sshUser || job.shared.sshUser || "exebox";
      const updated = appendHost(
        fleet,
        {
          name: job.shared.name,
          ip: resolved.ip,
          role: job.shared.role,
          arch: job.shared.arch,
          machine_class: machineClass,
          provider: job.provider,
          provider_meta: resolved.providerMeta ?? {},
          proxy_port: port,
          ssh_user: sshUser,
        },
        next,
      );
      saveFleet(cfg.fleetPath, updated);
      writeFleetInventory(cfg.fleetInventoryPath, updated);
      job.result = {
        ip: resolved.ip,
        proxyPort: port,
        hostName: job.shared.name,
      };
      setStep(job, "register", {
        status: "ok",
        finishedAt: new Date().toISOString(),
      });
      saveJob(cfg.jobsDir, job);

      const limit = job.shared.name;
      const workerRole = job.shared.role === "worker";

      // base
      setStep(job, "base", {
        status: "running",
        startedAt: new Date().toISOString(),
      });
      saveJob(cfg.jobsDir, job);
      const base = await runPlaybook(cfg, "playbooks/site.yml", limit);
      if (base.code !== 0) {
        throw new Error(`base failed: ${base.stderr || base.stdout}`);
      }
      setStep(job, "base", {
        status: "ok",
        finishedAt: new Date().toISOString(),
      });
      saveJob(cfg.jobsDir, job);

      // newt
      if (workerRole) {
        setStep(job, "newt", {
          status: "running",
          startedAt: new Date().toISOString(),
        });
        saveJob(cfg.jobsDir, job);
        const newt = await runPlaybook(cfg, "playbooks/newt.yml", limit);
        if (newt.code !== 0) {
          throw new Error(`newt failed: ${newt.stderr || newt.stdout}`);
        }
        setStep(job, "newt", {
          status: "ok",
          finishedAt: new Date().toISOString(),
        });
      } else {
        setStep(job, "newt", { status: "skipped" });
      }
      saveJob(cfg.jobsDir, job);

      // incus (the role also copies the server cert fingerprint back here)
      const fingerprintPath = join(cfg.jobsDir, `${job.id}.fingerprint`);
      if (workerRole) {
        setStep(job, "incus", {
          status: "running",
          startedAt: new Date().toISOString(),
        });
        saveJob(cfg.jobsDir, job);
        const incus = await runPlaybook(cfg, "playbooks/incus.yml", limit, [
          "-e",
          JSON.stringify({ incus_fingerprint_export_path: fingerprintPath }),
        ]);
        if (incus.code !== 0) {
          throw new Error(`incus failed: ${incus.stderr || incus.stdout}`);
        }
        setStep(job, "incus", {
          status: "ok",
          finishedAt: new Date().toISOString(),
        });
      } else {
        setStep(job, "incus", { status: "skipped" });
      }
      saveJob(cfg.jobsDir, job);

      // dashboard_merge — atomic merge only (no full exebox_web playbook)
      setStep(job, "dashboard_merge", {
        status: "running",
        startedAt: new Date().toISOString(),
      });
      saveJob(cfg.jobsDir, job);
      const fleetNow = loadFleet(cfg.fleetPath);
      const fingerprint = readFingerprintFile(fingerprintPath);
      if (workerRole && !fingerprint) {
        console.warn(
          `[provisioner] no Incus fingerprint for ${limit}; the dashboard will not verify its server certificate`,
        );
      }
      const workers = mergeWorkersJson({
        workersPath: cfg.workersJsonPath,
        fleet: fleetNow,
        endpointHost: cfg.endpointHost,
        fingerprints: fingerprint ? { [limit]: fingerprint } : undefined,
      });
      atomicWriteWorkersJson(cfg.workersJsonPath, workers);
      setStep(job, "dashboard_merge", {
        status: "ok",
        finishedAt: new Date().toISOString(),
      });

      job.status = "ok";
      job.updatedAt = new Date().toISOString();
      saveJob(cfg.jobsDir, job);
      return job;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const running = job.steps.find((s) => s.status === "running");
      if (running) {
        setStep(job, running.id, {
          status: "error",
          error: msg,
          finishedAt: new Date().toISOString(),
        });
      }
      job.status = "error";
      job.error = msg;
      job.updatedAt = new Date().toISOString();
      saveJob(cfg.jobsDir, job);
      return job;
    }
  });
}
