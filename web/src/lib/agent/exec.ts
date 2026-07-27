import { loadClientMaterial } from "@/lib/incus/config";
import { requestIncusRaw } from "@/lib/incus/http";
import { runOperation, type IncusOperation } from "@/lib/incus/ops";
import type { IncusWorkerConfig } from "@/lib/incus/types";
import {
  exitCodeFromOp,
  execRequestBody,
  type ExecRequest,
  type ExecResult,
} from "./exec-body";

export type { ExecRequest, ExecResult };
export {
  execRequestBody,
  mapExecResult,
  parseExecBody,
} from "./exec-body";

function outputPaths(op: IncusOperation): { stdout?: string; stderr?: string } {
  const meta = op.metadata ?? {};
  const output = meta.output as Record<string, string> | undefined;
  if (!output || typeof output !== "object") return {};
  return {
    stdout: typeof output["1"] === "string" ? output["1"] : undefined,
    stderr: typeof output["2"] === "string" ? output["2"] : undefined,
  };
}

async function fetchLog(
  worker: IncusWorkerConfig,
  path: string | undefined,
  cert: Buffer,
  key: Buffer,
): Promise<string> {
  if (!path) return "";
  const res = await requestIncusRaw(worker, path, cert, key, {
    timeoutMs: 30_000,
  });
  if (!res.ok) return "";
  return res.data;
}

/** Sync Incus exec with record-output (no websockets). */
export async function execOnInstance(
  worker: IncusWorkerConfig,
  instanceId: string,
  req: ExecRequest,
): Promise<{ ok: true; result: ExecResult } | { ok: false; error: string }> {
  const { cert, key } = loadClientMaterial();
  const timeoutSec = req.timeout_sec ?? 120;
  const timeoutMs = timeoutSec * 1000;

  const started = await runOperation(
    worker,
    `/1.0/instances/${encodeURIComponent(instanceId)}/exec`,
    cert,
    key,
    {
      method: "POST",
      body: execRequestBody(req.command),
      timeoutMs,
    },
  );
  if (!started.ok) return started;

  const op = started.data;
  const paths = outputPaths(op);
  const [stdout, stderr] = await Promise.all([
    fetchLog(worker, paths.stdout, cert, key),
    fetchLog(worker, paths.stderr, cert, key),
  ]);

  return {
    ok: true,
    result: {
      exit_code: exitCodeFromOp(op),
      stdout,
      stderr,
    },
  };
}
