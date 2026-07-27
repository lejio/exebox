import type { IncusInstance, IncusWorkerConfig } from "../incus/types";

export type InstanceType = "virtual-machine" | "container";

export function instanceTypeFor(
  worker: IncusWorkerConfig,
  override?: string,
): InstanceType {
  if (override === "virtual-machine" || override === "vm") {
    return "virtual-machine";
  }
  if (override === "container") return "container";
  return worker.kvm === true ? "virtual-machine" : "container";
}

export type WorkerStock = {
  worker: IncusWorkerConfig;
  instances: IncusInstance[];
  warmReady: string[];
  online: boolean;
};

function isWarmReadyLocal(instance: IncusInstance): boolean {
  const cfg = instance.config ?? instance.expanded_config ?? {};
  return cfg["user.exebox.pool"] === "warm" && cfg["user.exebox.state"] === "ready";
}

/** Prefer online enabled workers with warm stock; then any online enabled. */
export function pickWorker(
  stocks: WorkerStock[],
  opts?: { pin?: string; skipWarm?: boolean },
): WorkerStock | null {
  const enabled = stocks.filter(
    (s) => s.worker.enabled !== false && s.online,
  );
  if (opts?.pin) {
    const hit = enabled.find((s) => s.worker.name === opts.pin);
    return hit ?? null;
  }

  if (!opts?.skipWarm) {
    const withWarm = enabled.filter((s) => s.warmReady.length > 0);
    if (withWarm.length > 0) {
      const kvm = withWarm.filter((s) => s.worker.kvm === true);
      return (kvm[0] ?? withWarm[0]) ?? null;
    }
  }

  const kvm = enabled.filter((s) => s.worker.kvm === true);
  return (kvm[0] ?? enabled[0]) ?? null;
}

export function stockFromList(
  worker: IncusWorkerConfig,
  instances: IncusInstance[],
  online: boolean,
): WorkerStock {
  return {
    worker,
    instances,
    warmReady: instances.filter(isWarmReadyLocal).map((i) => i.name),
    online,
  };
}
