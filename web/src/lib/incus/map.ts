import type {
  DiskStat,
  EnvironmentSnapshot,
  IncusInstance,
  IncusInstanceState,
  IncusResources,
  IncusStoragePool,
  IncusStoragePoolResources,
  IncusWorkerConfig,
  MemoryStat,
  WorkerSnapshot,
} from "./types";

export function memoryStat(
  usedBytes: number | undefined,
  totalBytes: number | undefined,
): MemoryStat | undefined {
  if (
    usedBytes === undefined ||
    totalBytes === undefined ||
    !Number.isFinite(usedBytes) ||
    !Number.isFinite(totalBytes) ||
    totalBytes <= 0
  ) {
    return undefined;
  }
  return {
    usedBytes,
    totalBytes,
    usedRatio: Math.min(1, Math.max(0, usedBytes / totalBytes)),
  };
}

export function diskFromPoolResources(
  poolName: string,
  resources: IncusStoragePoolResources | undefined,
): DiskStat | undefined {
  const total = resources?.space?.total;
  if (total === undefined || !Number.isFinite(total) || total <= 0) {
    return undefined;
  }
  const used = resources?.space?.used ?? 0;
  return {
    pool: poolName,
    usedBytes: used,
    totalBytes: total,
    usedRatio: Math.min(1, Math.max(0, used / total)),
  };
}

export function diskFromPools(
  pools: IncusStoragePool[],
  preferred = "default",
): DiskStat | undefined {
  const pool =
    pools.find((p) => p.name === preferred) ??
    pools.find((p) => p.space?.total) ??
    pools[0];
  if (!pool?.space?.total || pool.space.total <= 0) return undefined;
  const used = pool.space.used ?? 0;
  return {
    pool: pool.name,
    usedBytes: used,
    totalBytes: pool.space.total,
    usedRatio: Math.min(1, Math.max(0, used / pool.space.total)),
  };
}

export function preferredPoolName(
  pools: IncusStoragePool[] | undefined,
  preferred = "default",
): string {
  if (!pools || pools.length === 0) return preferred;
  if (pools.some((p) => p.name === preferred)) return preferred;
  return pools[0]?.name ?? preferred;
}

export function mapWorkerSnapshot(args: {
  worker: IncusWorkerConfig;
  online: boolean;
  error?: string;
  resources?: IncusResources;
  pools?: IncusStoragePool[];
  poolResources?: IncusStoragePoolResources;
  poolName?: string;
  instances?: IncusInstance[];
  /** When set, overrides Running/Ready count (registered user envs only). */
  registeredRunningCount?: number;
}): WorkerSnapshot {
  const {
    worker,
    online,
    error,
    resources,
    pools,
    poolResources,
    poolName,
    instances,
  } = args;
  const list = instances ?? [];
  const running = list.filter((i) => {
    const s = (i.status ?? "").toLowerCase();
    return s === "running" || s === "ready";
  });

  const name = poolName ?? preferredPoolName(pools);
  const disk =
    diskFromPoolResources(name, poolResources) ??
    (pools ? diskFromPools(pools) : undefined);

  const registeredRunning =
    typeof args.registeredRunningCount === "number" &&
    Number.isFinite(args.registeredRunningCount)
      ? Math.max(0, Math.floor(args.registeredRunningCount))
      : undefined;

  return {
    name: worker.name,
    label: worker.label?.trim() || worker.name,
    notes: worker.notes,
    enabled: worker.enabled !== false,
    groupId: worker.groupId,
    removable: worker.removable === true,
    provider: worker.provider ?? "unknown",
    arch: worker.arch ?? "unknown",
    online,
    endpoint: worker.endpoint,
    error,
    memory: memoryStat(resources?.memory?.used, resources?.memory?.total),
    disk,
    cpuCount: resources?.cpu?.total,
    instanceCount: list.length,
    runningCount: registeredRunning ?? running.length,
  };
}

export function mapEnvironment(args: {
  worker: string;
  instance: IncusInstance;
  state?: IncusInstanceState;
}): EnvironmentSnapshot | null {
  const { worker, instance, state } = args;
  // Warm-pool stock is not a user environment.
  if (!isAssignableEnvironment(instance)) {
    return null;
  }
  const status = state?.status ?? instance.status ?? "Unknown";
  const statusLower = status.toLowerCase();
  if (statusLower !== "running" && statusLower !== "ready") {
    return null;
  }

  const startedRaw = state?.started_at?.trim();
  const startedMs = startedRaw ? Date.parse(startedRaw) : Number.NaN;
  // Reject Go/Incus zero time and future clocks.
  const startedAt =
    Number.isFinite(startedMs) &&
    startedMs > Date.parse("2000-01-01T00:00:00.000Z") &&
    startedMs <= Date.now()
      ? new Date(startedMs).toISOString()
      : undefined;

  const cfg = instance.config ?? instance.expanded_config ?? {};
  const alias =
    typeof cfg["user.exebox.name"] === "string" &&
    cfg["user.exebox.name"].trim()
      ? cfg["user.exebox.name"].trim()
      : instance.name;

  return {
    name: alias,
    instanceId: instance.name,
    worker,
    type: instance.type ?? "container",
    status,
    architecture: instance.architecture,
    memory: memoryStat(state?.memory?.usage, state?.memory?.total),
    startedAt,
  };
}

/** True when an Incus instance should be tracked as a configured user environment. */
export function isAssignableEnvironment(instance: IncusInstance): boolean {
  const cfg = instance.config ?? instance.expanded_config ?? {};
  const pool = cfg["user.exebox.pool"];
  if (pool === "warm" || pool === "warming") return false;
  if (pool === "assigned") return true;
  if (cfg["user.exebox.name"]) return true;
  return false;
}

/** Keep live mapped envs that appear in the SQLite registry (by instance id or alias). */
export function filterEnvironmentsByRegistry(
  environments: EnvironmentSnapshot[],
  registered: Iterable<{ name: string; instanceId?: string } | string>,
): EnvironmentSnapshot[] {
  const allowNames = new Set<string>();
  const allowIds = new Set<string>();
  for (const row of registered) {
    if (typeof row === "string") {
      const n = row.trim();
      if (n) allowNames.add(n);
      continue;
    }
    const name = row.name?.trim();
    const id = row.instanceId?.trim();
    if (name) allowNames.add(name);
    if (id) allowIds.add(id);
  }
  if (allowNames.size === 0 && allowIds.size === 0) return [];
  return environments.filter(
    (e) => allowIds.has(e.instanceId) || allowNames.has(e.name),
  );
}

/** Sum host capacity across workers (missing fields skipped). */
export function poolTotals(workers: WorkerSnapshot[]): {
  cpuCount: number;
  memoryUsedBytes: number;
  memoryTotalBytes: number;
  diskUsedBytes: number;
  diskTotalBytes: number;
} {
  let cpuCount = 0;
  let memoryUsedBytes = 0;
  let memoryTotalBytes = 0;
  let diskUsedBytes = 0;
  let diskTotalBytes = 0;
  for (const w of workers) {
    if (!w.enabled) continue;
    if (typeof w.cpuCount === "number" && Number.isFinite(w.cpuCount)) {
      cpuCount += w.cpuCount;
    }
    if (w.memory) {
      memoryUsedBytes += w.memory.usedBytes;
      memoryTotalBytes += w.memory.totalBytes;
    }
    if (w.disk) {
      diskUsedBytes += w.disk.usedBytes;
      diskTotalBytes += w.disk.totalBytes;
    }
  }
  return {
    cpuCount,
    memoryUsedBytes,
    memoryTotalBytes,
    diskUsedBytes,
    diskTotalBytes,
  };
}

export function formatBytes(n: number | undefined): string {
  if (n === undefined || !Number.isFinite(n)) return "—";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  const digits = i === 0 ? 0 : v >= 10 ? 1 : 2;
  return `${v.toFixed(digits)} ${units[i]}`;
}

export function formatPercent(ratio: number | undefined): string {
  if (ratio === undefined || !Number.isFinite(ratio)) return "—";
  return `${Math.round(ratio * 100)}%`;
}

/** Human uptime from an ISO start timestamp (e.g. `2d 4h`, `3h 12m`, `45m`). */
export function formatUptime(
  startedAt: string | undefined,
  nowMs = Date.now(),
): string {
  if (!startedAt) return "—";
  const start = Date.parse(startedAt);
  if (!Number.isFinite(start) || start > nowMs) return "—";
  let sec = Math.floor((nowMs - start) / 1000);
  if (sec < 0) return "—";
  if (sec < 60) return `${sec}s`;
  const days = Math.floor(sec / 86_400);
  sec %= 86_400;
  const hours = Math.floor(sec / 3_600);
  sec %= 3_600;
  const minutes = Math.floor(sec / 60);
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  return `${minutes}m`;
}
