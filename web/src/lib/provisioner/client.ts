import { request as httpRequest } from "node:http";
import type { ProvisionJob, ProviderInfo } from "./types";

const SOCK =
  process.env.EXEBOX_PROVISIONER_SOCK?.trim() ||
  "/run/exebox/provisioner.sock";

async function provisionerFetch<T>(
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; data: T }> {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        socketPath: SOCK,
        path,
        method,
        headers: {
          "Content-Type": "application/json",
          ...(payload
            ? { "Content-Length": Buffer.byteLength(payload) }
            : {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf8");
          let data: T;
          try {
            data = raw ? (JSON.parse(raw) as T) : ({} as T);
          } catch {
            reject(new Error(`Invalid provisioner response: ${raw}`));
            return;
          }
          resolve({ status: res.statusCode ?? 500, data });
        });
      },
    );
    req.on("error", (err) => {
      reject(
        new Error(
          `Provisioner unreachable at ${SOCK}: ${err.message}`,
        ),
      );
    });
    if (payload) req.write(payload);
    req.end();
  });
}

export async function listProviders(): Promise<ProviderInfo[]> {
  const { status, data } = await provisionerFetch<{
    providers?: ProviderInfo[];
    error?: string;
  }>("GET", "/providers");
  if (status >= 400) {
    throw new Error(data.error || `providers failed (${status})`);
  }
  return data.providers ?? [];
}

export async function createServerJob(input: {
  provider: string;
  shared: Record<string, unknown>;
  params: Record<string, unknown>;
}): Promise<ProvisionJob> {
  const { status, data } = await provisionerFetch<{
    job?: ProvisionJob;
    error?: string;
  }>("POST", "/jobs", input);
  if (status >= 400 || !data.job) {
    throw new Error(data.error || `create job failed (${status})`);
  }
  return data.job;
}

export async function getServerJob(id: string): Promise<ProvisionJob> {
  const { status, data } = await provisionerFetch<{
    job?: ProvisionJob;
    error?: string;
  }>("GET", `/jobs/${encodeURIComponent(id)}`);
  if (status >= 400 || !data.job) {
    throw new Error(data.error || `job not found (${status})`);
  }
  return data.job;
}

export type WorkerSettingsPatch = {
  label?: string | null;
  notes?: string | null;
  enabled?: boolean;
  groupId?: string | null;
};

export type WorkerSettingsResult = {
  name: string;
  settings: {
    label?: string;
    notes?: string;
    enabled?: boolean;
    groupId?: string;
  };
};

export async function patchWorkerSettings(
  name: string,
  patch: WorkerSettingsPatch,
): Promise<WorkerSettingsResult> {
  const { status, data } = await provisionerFetch<
    WorkerSettingsResult & { error?: string }
  >("PATCH", `/workers/${encodeURIComponent(name)}`, patch);
  if (status >= 400) {
    throw new Error(data.error || `patch worker failed (${status})`);
  }
  return { name: data.name, settings: data.settings ?? {} };
}

export type RemoveWorkerResult = {
  name: string;
  removed: boolean;
  fleet?: boolean;
  freedProxyPort?: number;
};

export async function removeWorker(
  name: string,
  confirmName: string,
): Promise<RemoveWorkerResult> {
  const { status, data } = await provisionerFetch<
    RemoveWorkerResult & { error?: string }
  >("DELETE", `/workers/${encodeURIComponent(name)}`, { confirmName });
  if (status >= 400) {
    throw new Error(data.error || `remove worker failed (${status})`);
  }
  return {
    name: data.name,
    removed: data.removed === true,
    fleet: data.fleet,
    freedProxyPort: data.freedProxyPort,
  };
}

export type ComputeGroup = {
  id: string;
  name: string;
  notes?: string;
  createdAt: string;
};

export async function listGroups(): Promise<ComputeGroup[]> {
  const { status, data } = await provisionerFetch<{
    groups?: ComputeGroup[];
    error?: string;
  }>("GET", "/groups");
  if (status >= 400) {
    throw new Error(data.error || `list groups failed (${status})`);
  }
  return data.groups ?? [];
}

export async function createGroup(input: {
  name: string;
  notes?: string;
}): Promise<ComputeGroup> {
  const { status, data } = await provisionerFetch<{
    group?: ComputeGroup;
    error?: string;
  }>("POST", "/groups", input);
  if (status >= 400 || !data.group) {
    throw new Error(data.error || `create group failed (${status})`);
  }
  return data.group;
}

export async function patchGroup(
  id: string,
  patch: { name?: string; notes?: string | null },
): Promise<ComputeGroup> {
  const { status, data } = await provisionerFetch<{
    group?: ComputeGroup;
    error?: string;
  }>("PATCH", `/groups/${encodeURIComponent(id)}`, patch);
  if (status >= 400 || !data.group) {
    throw new Error(data.error || `patch group failed (${status})`);
  }
  return data.group;
}

export async function deleteGroup(id: string): Promise<void> {
  const { status, data } = await provisionerFetch<{ error?: string }>(
    "DELETE",
    `/groups/${encodeURIComponent(id)}`,
  );
  if (status >= 400) {
    throw new Error(data.error || `delete group failed (${status})`);
  }
}

export type MailConfigPublic = {
  provider: "none" | "resend";
  from: string;
  replyTo: string;
  apiKeyConfigured: boolean;
  apiKeyLast4: string;
};

export type MailConfigSecret = {
  provider: "none" | "resend";
  apiKey?: string;
  from?: string;
  replyTo?: string;
};

export async function getMailConfig(): Promise<{
  mail: MailConfigPublic;
  secret: MailConfigSecret;
}> {
  const { status, data } = await provisionerFetch<{
    mail?: MailConfigPublic;
    _secret?: MailConfigSecret;
    error?: string;
  }>("GET", "/mail");
  if (status >= 400 || !data.mail) {
    throw new Error(data.error || `get mail failed (${status})`);
  }
  return {
    mail: data.mail,
    secret: data._secret ?? { provider: data.mail.provider },
  };
}

export async function putMailConfig(body: {
  provider: "none" | "resend";
  apiKey?: string | null;
  from?: string | null;
  replyTo?: string | null;
}): Promise<MailConfigPublic> {
  const { status, data } = await provisionerFetch<{
    mail?: MailConfigPublic;
    error?: string;
  }>("PUT", "/mail", body);
  if (status >= 400 || !data.mail) {
    throw new Error(data.error || `put mail failed (${status})`);
  }
  return data.mail;
}

export type MetricSampleInput = {
  worker: string;
  cpuRatio?: number | null;
  ramRatio?: number | null;
  diskRatio?: number | null;
  envCount?: number | null;
};

export type MetricSample = {
  ts: number;
  worker: string;
  cpuRatio: number | null;
  ramRatio: number | null;
  diskRatio: number | null;
  envCount: number | null;
};

/** Fire-and-forget friendly: resolves even when provisioner is down (caller may ignore). */
export async function postMetricSamples(input: {
  ts: number;
  samples: MetricSampleInput[];
}): Promise<number> {
  const { status, data } = await provisionerFetch<{
    inserted?: number;
    error?: string;
  }>("POST", "/metrics/samples", input);
  if (status >= 400) {
    throw new Error(data.error || `post metrics failed (${status})`);
  }
  return data.inserted ?? 0;
}

export async function getMetricHistory(opts?: {
  worker?: string;
  from?: number;
  to?: number;
  limit?: number;
}): Promise<MetricSample[]> {
  const params = new URLSearchParams();
  if (opts?.worker) params.set("worker", opts.worker);
  if (opts?.from !== undefined) params.set("from", String(opts.from));
  if (opts?.to !== undefined) params.set("to", String(opts.to));
  if (opts?.limit !== undefined) params.set("limit", String(opts.limit));
  const qs = params.toString();
  const { status, data } = await provisionerFetch<{
    samples?: MetricSample[];
    error?: string;
  }>("GET", `/metrics/history${qs ? `?${qs}` : ""}`);
  if (status >= 400) {
    throw new Error(data.error || `metrics history failed (${status})`);
  }
  return data.samples ?? [];
}

export type AuditEvent = {
  id: number;
  ts: number;
  kind: string;
  subject: string | null;
  payload: Record<string, unknown> | null;
};

export async function listEvents(limit = 100): Promise<AuditEvent[]> {
  const { status, data } = await provisionerFetch<{
    events?: AuditEvent[];
    error?: string;
  }>("GET", `/events?limit=${encodeURIComponent(String(limit))}`);
  if (status >= 400) {
    throw new Error(data.error || `list events failed (${status})`);
  }
  return data.events ?? [];
}

export type RegisteredEnvironment = {
  name: string;
  instanceId: string;
  worker: string;
  instanceType?: string;
  createdAt: string;
  updatedAt: string;
};

export type EnvironmentDesired = {
  name: string;
  instanceId: string;
  worker: string;
  instanceType?: string;
};

/** Fire-and-forget friendly when provisioner is down (local UI). */
export async function reconcileEnvironments(
  environments: EnvironmentDesired[],
  scopeWorkers?: string[],
): Promise<RegisteredEnvironment[]> {
  const { status, data } = await provisionerFetch<{
    environments?: RegisteredEnvironment[];
    error?: string;
  }>("POST", "/environments/reconcile", {
    environments,
    ...(scopeWorkers && scopeWorkers.length > 0 ? { scopeWorkers } : {}),
  });
  if (status >= 400) {
    throw new Error(data.error || `reconcile environments failed (${status})`);
  }
  return data.environments ?? [];
}

export async function listRegisteredEnvironments(): Promise<
  RegisteredEnvironment[]
> {
  const { status, data } = await provisionerFetch<{
    environments?: RegisteredEnvironment[];
    error?: string;
  }>("GET", "/environments");
  if (status >= 400) {
    throw new Error(data.error || `list environments failed (${status})`);
  }
  return data.environments ?? [];
}

/** Best-effort: ignore when provisioner is down (local UI). */
export async function deleteRegisteredEnvironment(
  name: string,
): Promise<boolean> {
  const { status, data } = await provisionerFetch<{
    deleted?: boolean;
    error?: string;
  }>("DELETE", `/environments/${encodeURIComponent(name)}`);
  if (status === 404) return false;
  if (status >= 400) {
    throw new Error(data.error || `delete environment failed (${status})`);
  }
  return data.deleted === true;
}

/** Upsert registry row after durable create/claim. */
export async function upsertRegisteredEnvironment(
  env: EnvironmentDesired,
): Promise<RegisteredEnvironment | null> {
  const { status, data } = await provisionerFetch<{
    environment?: RegisteredEnvironment;
    error?: string;
  }>("PUT", `/environments/${encodeURIComponent(env.name)}`, {
    instanceId: env.instanceId,
    worker: env.worker,
    instanceType: env.instanceType,
  });
  if (status >= 400) {
    throw new Error(data.error || `upsert environment failed (${status})`);
  }
  return data.environment ?? null;
}
