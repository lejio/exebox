/** Worker remote as configured for the dashboard BFF. */
export type IncusWorkerConfig = {
  name: string;
  endpoint: string;
  fingerprint?: string;
  /** Opaque provider id (contabo, oci, gcp, aws, azure, custom, bare_metal, …). */
  provider?: string;
  arch?: string;
  /** When true, prefer Incus virtual-machine sandboxes. */
  kvm?: boolean;
  /** Dashboard display name (inventory hostname stays in `name`). */
  label?: string;
  /** Freeform operator notes. */
  notes?: string;
  /** When false, skip Incus polling and show as paused. Default true. */
  enabled?: boolean;
  /** Compute group id (from hub SQLite / provisioner). */
  groupId?: string;
  /** True when the host is fleet-owned and can be freed from the dashboard. */
  removable?: boolean;
};

/** Raw Incus API envelope. */
export type IncusResponse<T> = {
  type: string;
  status: string;
  status_code: number;
  metadata: T;
};

export type IncusResources = {
  memory?: {
    total?: number;
    used?: number;
  };
  cpu?: {
    total?: number;
  };
  storage?: {
    disks?: Array<{
      id?: string;
      size?: string | number;
      type?: string;
    }>;
  };
};

export type IncusStoragePool = {
  name: string;
  driver: string;
  status?: string;
  space?: {
    used?: number;
    total?: number;
  };
  used_by?: string[];
};

/** GET /1.0/storage-pools/{name}/resources — source of SSD used/total. */
export type IncusStoragePoolResources = {
  space?: {
    used?: number;
    total?: number;
  };
  inodes?: {
    used?: number;
    total?: number;
  };
};

export type IncusInstance = {
  name: string;
  type?: string;
  status?: string;
  status_code?: number;
  architecture?: string;
  profiles?: string[];
  /** Instance config keys (recursion≥1). */
  config?: Record<string, string>;
  expanded_config?: Record<string, string>;
  expanded_devices?: Record<string, Record<string, string>>;
};

export type IncusInstanceState = {
  status?: string;
  status_code?: number;
  memory?: {
    usage?: number;
    usage_peak?: number;
    total?: number;
  };
  cpu?: {
    usage?: number;
  };
  disk?: Record<
    string,
    {
      usage?: number;
      total?: number;
    }
  >;
  network?: Record<string, unknown>;
  /** RFC3339 timestamp from Incus (`instance_state_started_at`). */
  started_at?: string;
};

/** Dashboard DTOs */

export type MemoryStat = {
  usedBytes: number;
  totalBytes: number;
  usedRatio: number;
};

export type DiskStat = {
  usedBytes: number;
  totalBytes: number;
  usedRatio: number;
  pool: string;
};

export type WorkerSnapshot = {
  name: string;
  /** Display name; falls back to `name` when unset. */
  label: string;
  notes?: string;
  enabled: boolean;
  /** Compute group id when assigned. */
  groupId?: string;
  /** Fleet-owned workers can be freed from the dashboard. */
  removable: boolean;
  provider: string;
  arch: string;
  online: boolean;
  endpoint: string;
  error?: string;
  memory?: MemoryStat;
  disk?: DiskStat;
  cpuCount?: number;
  instanceCount: number;
  runningCount: number;
};

export type EnvironmentSnapshot = {
  /** Human alias (`user.exebox.name`) when set; else Incus instance name. */
  name: string;
  /** Opaque Incus instance name (`ebx-<hex>` / legacy). */
  instanceId: string;
  worker: string;
  type: string;
  status: string;
  architecture?: string;
  memory?: MemoryStat;
  /** ISO timestamp when the instance last started (from Incus `started_at`). */
  startedAt?: string;
};

export type DashboardSnapshot = {
  ts: number;
  workers: WorkerSnapshot[];
  environments: EnvironmentSnapshot[];
};
