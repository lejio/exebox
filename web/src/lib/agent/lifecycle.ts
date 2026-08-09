import { loadClientMaterial, loadWorkers } from "@/lib/incus/config";
import { requestIncus } from "@/lib/incus/http";
import { primaryIpv4 } from "@/lib/incus/ipv4";
import { runOperation } from "@/lib/incus/ops";
import type {
  IncusInstance,
  IncusInstanceState,
  IncusWorkerConfig,
} from "@/lib/incus/types";
import { upsertRegisteredEnvironment } from "@/lib/provisioner/client";
import {
  agentUserData,
  allocateGuestIp,
  parseGatewayCidr,
  staticNetworkConfig,
} from "./netalloc";
import { newEphemeralAlias, newInstanceId, validateAlias } from "./names";
import {
  instanceTypeFor,
  pickWorker,
  stockFromList,
  type InstanceType,
  type WorkerStock,
} from "./placement";
import {
  ensureGuestHttps,
  guestHttpsUrl,
} from "@/lib/pangolin/guest-https";
import { claimWarmConfig, matchInstance } from "./pool";
import {
  allowsWarmClaim,
  DEFAULT_LIMITS_MEMORY,
  parseLimitsMemory,
  type LimitsMemory,
} from "./memory";

const DEFAULT_IMAGE = "ubuntu/24.04/cloud";
const DEFAULT_PROFILE = "exebox";
const WAIT_READY_MS = 300_000;

export type SandboxDto = {
  name: string;
  instance_id: string;
  worker: string;
  type: string;
  status: string;
  ipv4?: string;
  architecture?: string;
  /** Public HTTPS URL when Pangolin guest route is configured. */
  https?: string;
};

export type LifecycleError = { ok: false; error: string; status: number };

function baseDomain(): string {
  return (
    process.env.EXEBOX_BASE_DOMAIN?.trim() ||
    process.env.EXEBOX_DOMAIN?.trim() ||
    "exebox.dev"
  );
}

function hostnameFor(alias: string): string {
  return `${alias}.${baseDomain()}`;
}

async function listInstances(
  worker: IncusWorkerConfig,
  cert: Buffer,
  key: Buffer,
): Promise<{ ok: true; data: IncusInstance[] } | { ok: false; error: string }> {
  const res = await requestIncus<IncusInstance[]>(
    worker,
    "/1.0/instances?recursion=1",
    cert,
    key,
    { timeoutMs: 15_000 },
  );
  if (!res.ok) return res;
  return { ok: true, data: Array.isArray(res.data) ? res.data : [] };
}

async function instanceState(
  worker: IncusWorkerConfig,
  name: string,
  cert: Buffer,
  key: Buffer,
): Promise<IncusRequestState> {
  const res = await requestIncus<IncusInstanceState>(
    worker,
    `/1.0/instances/${encodeURIComponent(name)}/state`,
    cert,
    key,
    { timeoutMs: 15_000 },
  );
  if (!res.ok) return { ok: false, error: res.error };
  return { ok: true, data: res.data };
}

type IncusRequestState =
  | { ok: true; data: IncusInstanceState }
  | { ok: false; error: string };

async function patchConfig(
  worker: IncusWorkerConfig,
  instanceId: string,
  config: Record<string, string>,
  cert: Buffer,
  key: Buffer,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const res = await requestIncus(
    worker,
    `/1.0/instances/${encodeURIComponent(instanceId)}`,
    cert,
    key,
    { method: "PATCH", body: { config }, timeoutMs: 30_000 },
  );
  if (!res.ok) return res;
  return { ok: true };
}

type NetworkMeta = {
  config?: Record<string, string>;
};

async function readGatewayCidr(
  worker: IncusWorkerConfig,
  cert: Buffer,
  key: Buffer,
): Promise<{ ok: true; cidr: string } | { ok: false; error: string }> {
  const res = await requestIncus<NetworkMeta>(
    worker,
    "/1.0/networks/incusbr0",
    cert,
    key,
  );
  if (!res.ok) return res;
  const cidr = res.data?.config?.["ipv4.address"]?.trim();
  if (!cidr) {
    return { ok: false, error: "incusbr0 missing config.ipv4.address" };
  }
  return { ok: true, cidr };
}

function usedIpv4s(_instances: IncusInstance[]): Set<string> {
  void _instances;
  // Best-effort empty set; hash-based allocation + Incus create handles collisions.
  return new Set<string>();
}

async function waitReady(
  worker: IncusWorkerConfig,
  instanceId: string,
  instanceType: InstanceType,
  cert: Buffer,
  key: Buffer,
  timeoutMs = WAIT_READY_MS,
): Promise<{ ok: true; ipv4?: string } | { ok: false; error: string }> {
  const isVm = instanceType === "virtual-machine";
  const start = Date.now();
  let lastStatus = "";

  while (Date.now() - start < timeoutMs) {
    const st = await instanceState(worker, instanceId, cert, key);
    if (!st.ok) {
      await sleep(3_000);
      continue;
    }
    const status = st.data.status ?? "";
    lastStatus = status;
    if (status.toLowerCase() === "error") {
      return {
        ok: false,
        error: `instance '${instanceId}' entered status ${status}`,
      };
    }
    if (status.toLowerCase() === "stopped") {
      await runOperation(
        worker,
        `/1.0/instances/${encodeURIComponent(instanceId)}/state`,
        cert,
        key,
        {
          method: "PUT",
          body: { action: "start", timeout: 120 },
          timeoutMs: 120_000,
        },
      );
      await sleep(3_000);
      continue;
    }
    const running =
      status.toLowerCase() === "running" || status.toLowerCase() === "ready";
    if (!running) {
      await sleep(2_000);
      continue;
    }
    const processes = (st.data as { processes?: number }).processes;
    const agentOk = isVm ? typeof processes === "number" && processes > 0 : true;
    if (agentOk) {
      const ip = primaryIpv4(st.data);
      if (ip) return { ok: true, ipv4: ip };
      // Containers/VMs may take a moment for static IP; accept ready without IP for exec.
      if (!isVm || (typeof processes === "number" && processes > 0)) {
        // Keep waiting a bit for IP, but after half timeout accept without.
        if (Date.now() - start > timeoutMs / 2) {
          return { ok: true, ipv4: ip };
        }
      }
    }
    await sleep(3_000);
  }
  return {
    ok: false,
    error: `timed out waiting for ready/IP on '${instanceId}' (last status: ${lastStatus})`,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function collectStocks(
  workers: IncusWorkerConfig[],
  cert: Buffer,
  key: Buffer,
): Promise<WorkerStock[]> {
  const results = await Promise.all(
    workers.map(async (worker) => {
      if (worker.enabled === false) {
        return stockFromList(worker, [], false);
      }
      const listed = await listInstances(worker, cert, key);
      if (!listed.ok) return stockFromList(worker, [], false);
      return stockFromList(worker, listed.data, true);
    }),
  );
  return results;
}

function createInstanceBody(opts: {
  name: string;
  alias: string;
  hostname: string;
  instanceType: InstanceType;
  image: string;
  from?: string;
  userData: string;
  networkConfig: string;
  ephemeral?: boolean;
  limitsMemory: LimitsMemory;
}): Record<string, unknown> {
  const config: Record<string, string> = {
    "limits.memory": opts.limitsMemory,
    "cloud-init.user-data": opts.userData,
    "cloud-init.network-config": opts.networkConfig,
    "user.exebox.name": opts.alias,
    "user.exebox.hostname": opts.hostname,
    "user.exebox.instance_type": opts.instanceType,
    "user.exebox.memory": opts.limitsMemory,
    "user.exebox.pool": "assigned",
    "user.exebox.state": "ready",
  };
  if (opts.ephemeral) {
    config["user.exebox.ephemeral"] = "true";
  }

  const source = opts.from
    ? {
        type: "image",
        alias: opts.from.startsWith("exebox/base/")
          ? opts.from
          : `exebox/base/${opts.from}`,
      }
    : {
        type: "image",
        alias: opts.image,
        protocol: "simplestreams",
        server: "https://images.linuxcontainers.org",
      };

  return {
    name: opts.name,
    type: opts.instanceType,
    profiles: [DEFAULT_PROFILE],
    // Avoid Incus ephemeral flag — first-boot reboot would auto-delete.
    ephemeral: false,
    config,
    source,
  };
}

async function coldCreate(
  worker: IncusWorkerConfig,
  instances: IncusInstance[],
  opts: {
    alias: string;
    instanceType: InstanceType;
    image: string;
    from?: string;
    ephemeral?: boolean;
    limitsMemory: LimitsMemory;
  },
  cert: Buffer,
  key: Buffer,
): Promise<
  | { ok: true; instanceId: string; ipv4?: string }
  | { ok: false; error: string }
> {
  const gateway = await readGatewayCidr(worker, cert, key);
  if (!gateway.ok) return gateway;
  const { gateway: gw, prefix } = parseGatewayCidr(gateway.cidr);
  const guestIp = allocateGuestIp(gateway.cidr, opts.alias, usedIpv4s(instances));
  const hostname = hostnameFor(opts.alias);
  const instanceId = opts.ephemeral
    ? opts.alias.startsWith("ebxtmp-")
      ? opts.alias
      : newInstanceId()
    : newInstanceId();
  // Ephemeral aliases are ebxtmp-*; durable ids are ebx-*.
  const name = opts.ephemeral ? opts.alias : instanceId;

  const body = createInstanceBody({
    name,
    alias: opts.alias,
    hostname,
    instanceType: opts.instanceType,
    image: opts.image,
    from: opts.from,
    userData: agentUserData(hostname),
    networkConfig: staticNetworkConfig(guestIp, gw, prefix),
    ephemeral: opts.ephemeral,
    limitsMemory: opts.limitsMemory,
  });

  const created = await runOperation(
    worker,
    "/1.0/instances",
    cert,
    key,
    { method: "POST", body, timeoutMs: 180_000 },
  );
  if (!created.ok) return created;

  const started = await runOperation(
    worker,
    `/1.0/instances/${encodeURIComponent(name)}/state`,
    cert,
    key,
    {
      method: "PUT",
      body: { action: "start", timeout: 120 },
      timeoutMs: 120_000,
    },
  );
  if (!started.ok) {
    await runOperation(worker, `/1.0/instances/${encodeURIComponent(name)}`, cert, key, {
      method: "DELETE",
    });
    return started;
  }

  const ready = await waitReady(worker, name, opts.instanceType, cert, key);
  if (!ready.ok) {
    await runOperation(
      worker,
      `/1.0/instances/${encodeURIComponent(name)}/state`,
      cert,
      key,
      {
        method: "PUT",
        body: { action: "stop", timeout: 60, force: true },
      },
    );
    await runOperation(worker, `/1.0/instances/${encodeURIComponent(name)}`, cert, key, {
      method: "DELETE",
    });
    return ready;
  }
  return { ok: true, instanceId: name, ipv4: ready.ipv4 ?? guestIp };
}

async function claimOrCreate(
  opts: {
    alias: string;
    worker?: string;
    image?: string;
    from?: string;
    type?: string;
    ephemeral?: boolean;
    limitsMemory?: LimitsMemory;
  },
): Promise<
  | {
      ok: true;
      worker: IncusWorkerConfig;
      instanceId: string;
      instanceType: InstanceType;
      ipv4?: string;
      status: string;
    }
  | { ok: false; error: string; status: number }
> {
  const { cert, key } = loadClientMaterial();
  const workers = await loadWorkers();
  if (workers.length === 0) {
    return { ok: false, error: "No Incus workers configured", status: 503 };
  }

  const limitsMemory = opts.limitsMemory ?? DEFAULT_LIMITS_MEMORY;
  const stocks = await collectStocks(workers, cert, key);
  const skipWarm = Boolean(opts.from) || !allowsWarmClaim(limitsMemory);
  const picked = pickWorker(stocks, { pin: opts.worker, skipWarm });
  if (!picked) {
    return {
      ok: false,
      error: opts.worker
        ? `worker '${opts.worker}' not found or offline`
        : "No online workers available",
      status: 503,
    };
  }

  const instanceType = instanceTypeFor(picked.worker, opts.type);
  const image = opts.image?.trim() || DEFAULT_IMAGE;

  if (!skipWarm && picked.warmReady.length > 0) {
    for (const warmName of picked.warmReady) {
      const warmInst = picked.instances.find((i) => i.name === warmName);
      const warmType =
        (warmInst?.type as InstanceType | undefined) ?? instanceType;
      const patched = await patchConfig(
        picked.worker,
        warmName,
        claimWarmConfig({
          alias: opts.alias,
          hostname: hostnameFor(opts.alias),
          instanceType: warmType,
        }),
        cert,
        key,
      );
      if (!patched.ok) continue;
      const st = await instanceState(picked.worker, warmName, cert, key);
      const ipv4 = st.ok ? primaryIpv4(st.data) : undefined;
      return {
        ok: true,
        worker: picked.worker,
        instanceId: warmName,
        instanceType: warmType,
        ipv4,
        status: st.ok ? (st.data.status ?? "Running") : "Running",
      };
    }
  }

  const created = await coldCreate(
    picked.worker,
    picked.instances,
    {
      alias: opts.alias,
      instanceType,
      image,
      from: opts.from,
      ephemeral: opts.ephemeral,
      limitsMemory,
    },
    cert,
    key,
  );
  if (!created.ok) {
    return { ok: false, error: created.error, status: 502 };
  }
  return {
    ok: true,
    worker: picked.worker,
    instanceId: created.instanceId,
    instanceType,
    ipv4: created.ipv4,
    status: "Running",
  };
}

export async function createSandbox(body: {
  name?: string;
  worker?: string;
  image?: string;
  from?: string;
  type?: string;
  memory?: unknown;
}): Promise<{ ok: true; sandbox: SandboxDto } | LifecycleError> {
  const name = body.name?.trim() ?? "";
  const invalid = validateAlias(name);
  if (invalid) return { ok: false, error: invalid, status: 400 };
  if (body.image && body.from) {
    return { ok: false, error: "image and from are mutually exclusive", status: 400 };
  }
  const memory = parseLimitsMemory(body.memory);
  if (!memory.ok) {
    return { ok: false, error: memory.error, status: 400 };
  }

  // Reject duplicate alias across workers.
  const existing = await findSandbox(name);
  if (existing.ok) {
    return { ok: false, error: `sandbox '${name}' already exists`, status: 409 };
  }

  const result = await claimOrCreate({
    alias: name,
    worker: body.worker,
    image: body.image,
    from: body.from,
    type: body.type,
    ephemeral: false,
    limitsMemory: memory.value,
  });
  if (!result.ok) return result;

  try {
    await upsertRegisteredEnvironment({
      name,
      instanceId: result.instanceId,
      worker: result.worker.name,
      instanceType: result.instanceType,
    });
  } catch {
    // Local/dev without provisioner — next poll may not list it until registry exists.
  }

  let https: string | undefined;
  if (result.ipv4) {
    try {
      const routed = await ensureGuestHttps({
        alias: name,
        workerName: result.worker.name,
        guestIp: result.ipv4,
      });
      if (routed.ok && routed.url) {
        https = routed.url;
      } else if (!routed.ok) {
        console.warn(`[guest-https] ensure ${name}: ${routed.error}`);
      }
    } catch (e) {
      console.warn(
        `[guest-https] ensure ${name}: ${e instanceof Error ? e.message : e}`,
      );
    }
  }
  if (!https) {
    https = guestHttpsUrl(name, baseDomain());
  }

  return {
    ok: true,
    sandbox: {
      name,
      instance_id: result.instanceId,
      worker: result.worker.name,
      type: result.instanceType,
      status: result.status,
      ipv4: result.ipv4,
      https,
    },
  };
}

export async function findSandbox(
  name: string,
): Promise<{ ok: true; sandbox: SandboxDto; worker: IncusWorkerConfig; instanceId: string } | LifecycleError> {
  const trimmed = name.trim();
  if (!trimmed) return { ok: false, error: "name is required", status: 400 };

  const { cert, key } = loadClientMaterial();
  const workers = await loadWorkers();
  for (const worker of workers) {
    if (worker.enabled === false) continue;
    const listed = await listInstances(worker, cert, key);
    if (!listed.ok) continue;
    const hit = matchInstance(listed.data, trimmed);
    if (!hit) continue;
    const cfg = hit.config ?? hit.expanded_config ?? {};
    const pool = cfg["user.exebox.pool"];
    if (pool === "warm" || pool === "warming") continue;

    const st = await instanceState(worker, hit.name, cert, key);
    const alias =
      (typeof cfg["user.exebox.name"] === "string" && cfg["user.exebox.name"].trim()) ||
      hit.name;
    return {
      ok: true,
      worker,
      instanceId: hit.name,
      sandbox: {
        name: alias,
        instance_id: hit.name,
        worker: worker.name,
        type: hit.type ?? "container",
        status: st.ok ? (st.data.status ?? hit.status ?? "Unknown") : (hit.status ?? "Unknown"),
        ipv4: st.ok ? primaryIpv4(st.data) : undefined,
        architecture: hit.architecture,
      },
    };
  }
  return { ok: false, error: `sandbox '${trimmed}' not found`, status: 404 };
}

export async function listSandboxes(): Promise<SandboxDto[]> {
  const { cert, key } = loadClientMaterial();
  const workers = await loadWorkers();
  const out: SandboxDto[] = [];

  await Promise.all(
    workers.map(async (worker) => {
      if (worker.enabled === false) return;
      const listed = await listInstances(worker, cert, key);
      if (!listed.ok) return;
      for (const hit of listed.data) {
        const cfg = hit.config ?? hit.expanded_config ?? {};
        const pool = cfg["user.exebox.pool"];
        if (pool === "warm" || pool === "warming") continue;
        if (pool !== "assigned" && !cfg["user.exebox.name"]) continue;
        const status = (hit.status ?? "").toLowerCase();
        if (status !== "running" && status !== "ready") continue;
        const alias =
          (typeof cfg["user.exebox.name"] === "string" &&
            cfg["user.exebox.name"].trim()) ||
          hit.name;
        const st = await instanceState(worker, hit.name, cert, key);
        out.push({
          name: alias,
          instance_id: hit.name,
          worker: worker.name,
          type: hit.type ?? "container",
          status: st.ok ? (st.data.status ?? hit.status ?? "Unknown") : (hit.status ?? "Unknown"),
          ipv4: st.ok ? primaryIpv4(st.data) : undefined,
          architecture: hit.architecture,
        });
      }
    }),
  );

  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

/** Claim/create for ephemeral exec (does not register). */
export async function provisionEphemeral(opts: {
  worker?: string;
  image?: string;
  from?: string;
  type?: string;
  memory?: unknown;
}): Promise<
  | {
      ok: true;
      worker: IncusWorkerConfig;
      instanceId: string;
      instanceType: InstanceType;
    }
  | LifecycleError
> {
  const memory = parseLimitsMemory(opts.memory);
  if (!memory.ok) {
    return { ok: false, error: memory.error, status: 400 };
  }
  const alias = newEphemeralAlias();
  const result = await claimOrCreate({
    alias,
    worker: opts.worker,
    image: opts.image,
    from: opts.from,
    type: opts.type,
    ephemeral: true,
    limitsMemory: memory.value,
  });
  if (!result.ok) return result;
  return {
    ok: true,
    worker: result.worker,
    instanceId: result.instanceId,
    instanceType: result.instanceType,
  };
}

export async function destroyInstance(
  worker: IncusWorkerConfig,
  instanceId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const { cert, key } = loadClientMaterial();
  await runOperation(
    worker,
    `/1.0/instances/${encodeURIComponent(instanceId)}/state`,
    cert,
    key,
    {
      method: "PUT",
      body: { action: "stop", timeout: 120, force: true },
    },
  );
  const del = await runOperation(
    worker,
    `/1.0/instances/${encodeURIComponent(instanceId)}`,
    cert,
    key,
    { method: "DELETE" },
  );
  if (!del.ok && !/404|not found|does not exist/i.test(del.error)) {
    return del;
  }
  return { ok: true };
}
