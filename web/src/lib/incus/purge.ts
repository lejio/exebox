import { loadClientMaterial, loadWorkers } from "./config";
import { requestIncus } from "./http";
import { deleteRegisteredEnvironment } from "@/lib/provisioner/client";
import { deleteGuestHttps } from "@/lib/pangolin/guest-https";
import { collectDashboardSnapshot } from "./client";
import type { EnvironmentSnapshot, IncusWorkerConfig } from "./types";

type IncusOperation = {
  id?: string;
  status?: string;
  status_code?: number;
  err?: string;
};

const MUTATE_TIMEOUT_MS = 120_000;

async function waitOperation(
  worker: IncusWorkerConfig,
  op: IncusOperation,
  cert: Buffer,
  key: Buffer,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (op.status_code === 200 || op.status === "Success") {
    return { ok: true };
  }
  const id = op.id?.trim();
  if (!id) {
    if (op.err?.trim()) {
      return { ok: false, error: op.err };
    }
    return { ok: false, error: `Incus operation missing id (status ${op.status})` };
  }
  const waited = await requestIncus<IncusOperation>(
    worker,
    `/1.0/operations/${encodeURIComponent(id)}/wait?timeout=120`,
    cert,
    key,
    { timeoutMs: MUTATE_TIMEOUT_MS },
  );
  if (!waited.ok) return waited;
  const done = waited.data;
  if (done.err?.trim()) {
    return { ok: false, error: done.err };
  }
  if (done.status_code !== 200 && done.status !== "Success") {
    return {
      ok: false,
      error: `Incus operation ended with status ${done.status ?? "?"} code ${done.status_code ?? "?"}`,
    };
  }
  return { ok: true };
}

async function runOperation(
  worker: IncusWorkerConfig,
  path: string,
  cert: Buffer,
  key: Buffer,
  opts: { method: string; body?: unknown },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const res = await requestIncus<IncusOperation>(worker, path, cert, key, {
    method: opts.method,
    body: opts.body,
    timeoutMs: MUTATE_TIMEOUT_MS,
  });
  if (!res.ok) return res;
  return waitOperation(worker, res.data ?? {}, cert, key);
}

function isGoneError(message: string): boolean {
  return /404|not found|does not exist/i.test(message);
}

async function stopAndDeleteInstance(
  worker: IncusWorkerConfig,
  instanceId: string,
  cert: Buffer,
  key: Buffer,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const enc = encodeURIComponent(instanceId);
  const stop = await runOperation(
    worker,
    `/1.0/instances/${enc}/state`,
    cert,
    key,
    {
      method: "PUT",
      body: { action: "stop", timeout: 120, force: true },
    },
  );
  if (!stop.ok && !isGoneError(stop.error)) {
    // Already stopped / busy races: continue to delete (matches CLI `exebox down`).
  }

  const del = await runOperation(worker, `/1.0/instances/${enc}`, cert, key, {
    method: "DELETE",
  });
  if (!del.ok && !isGoneError(del.error)) {
    return del;
  }
  return { ok: true };
}

export type PurgeEnvironmentResult = {
  name: string;
  instanceId: string;
  worker: string;
  ok: boolean;
  error?: string;
};

function resolveTargets(
  environments: EnvironmentSnapshot[],
  names?: string[],
): EnvironmentSnapshot[] {
  if (!names || names.length === 0) return environments;
  const want = new Set(names.map((n) => n.trim()).filter(Boolean));
  return environments.filter((e) => want.has(e.name));
}

/** Stop + delete Incus instances (like `exebox down`) and drop registry rows. */
export async function purgeEnvironments(opts?: {
  names?: string[];
}): Promise<{ results: PurgeEnvironmentResult[]; ts: number }> {
  const snapshot = await collectDashboardSnapshot();
  const targets = resolveTargets(snapshot.environments, opts?.names);
  if (targets.length === 0) {
    return { results: [], ts: Date.now() };
  }

  const workers = await loadWorkers();
  const byName = new Map(workers.map((w) => [w.name, w]));
  const { cert, key } = loadClientMaterial();

  const results = await Promise.all(
    targets.map(async (env): Promise<PurgeEnvironmentResult> => {
      const worker = byName.get(env.worker);
      if (!worker) {
        return {
          name: env.name,
          instanceId: env.instanceId,
          worker: env.worker,
          ok: false,
          error: `worker '${env.worker}' not configured`,
        };
      }
      const destroyed = await stopAndDeleteInstance(
        worker,
        env.instanceId,
        cert,
        key,
      );
      if (!destroyed.ok) {
        return {
          name: env.name,
          instanceId: env.instanceId,
          worker: env.worker,
          ok: false,
          error: destroyed.error,
        };
      }
      try {
        await deleteRegisteredEnvironment(env.name);
      } catch {
        // Local/dev without provisioner — Incus delete is enough; next poll drops it.
      }
      try {
        const dropped = await deleteGuestHttps({ alias: env.name });
        if (!dropped.ok) {
          console.warn(`[guest-https] delete ${env.name}: ${dropped.error}`);
        }
      } catch (e) {
        console.warn(
          `[guest-https] delete ${env.name}: ${e instanceof Error ? e.message : e}`,
        );
      }
      return {
        name: env.name,
        instanceId: env.instanceId,
        worker: env.worker,
        ok: true,
      };
    }),
  );

  return { results, ts: Date.now() };
}

export async function purgeEnvironment(
  name: string,
): Promise<PurgeEnvironmentResult> {
  const trimmed = name.trim();
  if (!trimmed) {
    return {
      name: "",
      instanceId: "",
      worker: "",
      ok: false,
      error: "name is required",
    };
  }
  const { results } = await purgeEnvironments({ names: [trimmed] });
  const hit = results[0];
  if (!hit) {
    return {
      name: trimmed,
      instanceId: "",
      worker: "",
      ok: false,
      error: `environment '${trimmed}' not found`,
    };
  }
  return hit;
}
