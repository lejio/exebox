import { requestIncus, requestIncusRaw, type IncusRequestResult } from "./http";
import type { IncusWorkerConfig } from "./types";

export type IncusOperation = {
  id?: string;
  status?: string;
  status_code?: number;
  err?: string;
  metadata?: Record<string, unknown>;
  return?: number;
};

const DEFAULT_MUTATE_TIMEOUT_MS = 120_000;

export async function waitOperation(
  worker: IncusWorkerConfig,
  op: IncusOperation,
  cert: Buffer,
  key: Buffer,
  timeoutMs = DEFAULT_MUTATE_TIMEOUT_MS,
): Promise<IncusRequestResult<IncusOperation>> {
  if (op.status_code === 200 || op.status === "Success") {
    return { ok: true, data: op };
  }
  const id = op.id?.trim();
  if (!id) {
    if (op.err?.trim()) {
      return { ok: false, error: op.err };
    }
    return {
      ok: false,
      error: `Incus operation missing id (status ${op.status})`,
    };
  }
  const waited = await requestIncus<IncusOperation>(
    worker,
    `/1.0/operations/${encodeURIComponent(id)}/wait?timeout=${Math.floor(timeoutMs / 1000)}`,
    cert,
    key,
    { timeoutMs },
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
  return { ok: true, data: done };
}

export async function runOperation(
  worker: IncusWorkerConfig,
  path: string,
  cert: Buffer,
  key: Buffer,
  opts: { method: string; body?: unknown; timeoutMs?: number },
): Promise<IncusRequestResult<IncusOperation>> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_MUTATE_TIMEOUT_MS;
  const res = await requestIncus<IncusOperation>(worker, path, cert, key, {
    method: opts.method,
    body: opts.body,
    timeoutMs,
  });
  if (!res.ok) return res;
  return waitOperation(worker, res.data ?? {}, cert, key, timeoutMs);
}

export { requestIncusRaw };
