import type { IncusInstance } from "../incus/types";

export const POOL_WARM = "warm";
export const POOL_ASSIGNED = "assigned";
export const STATE_READY = "ready";

function configGet(
  instance: IncusInstance,
  key: string,
): string | undefined {
  const cfg = instance.config ?? instance.expanded_config ?? {};
  const v = cfg[key];
  return typeof v === "string" ? v : undefined;
}

/** Human alias from `user.exebox.name`, if set. */
export function exeboxAlias(instance: IncusInstance): string | undefined {
  const alias = configGet(instance, "user.exebox.name")?.trim();
  return alias || undefined;
}

/** True when the instance is warm-pool stock ready to claim. */
export function isWarmReady(instance: IncusInstance): boolean {
  return (
    configGet(instance, "user.exebox.pool") === POOL_WARM &&
    configGet(instance, "user.exebox.state") === STATE_READY
  );
}

/** Names of warm-ready instances on a worker. */
export function warmReadyNames(instances: IncusInstance[]): string[] {
  return instances.filter(isWarmReady).map((i) => i.name);
}

/** Config patch body to claim a warm instance (no rename). */
export function claimWarmConfig(opts: {
  alias: string;
  hostname: string;
  instanceType: string;
}): Record<string, string> {
  return {
    "user.exebox.name": opts.alias,
    "user.exebox.hostname": opts.hostname,
    "user.exebox.instance_type": opts.instanceType,
    "user.exebox.pool": POOL_ASSIGNED,
    "user.exebox.state": STATE_READY,
  };
}

/** Match by alias first, then exact Incus instance name. */
export function matchInstance(
  instances: IncusInstance[],
  query: string,
): IncusInstance | undefined {
  const byAlias = instances.find((i) => exeboxAlias(i) === query);
  if (byAlias) return byAlias;
  return instances.find((i) => i.name === query);
}
