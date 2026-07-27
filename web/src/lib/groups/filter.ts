import type {
  EnvironmentSnapshot,
  WorkerSnapshot,
} from "@/lib/incus/types";

/** Group filter: all workers, ungrouped only, or a specific group id. */
export type GroupFilter = "all" | "ungrouped" | string;

export function filterWorkersByGroup(
  workers: WorkerSnapshot[],
  filter: GroupFilter,
): WorkerSnapshot[] {
  if (filter === "all") return workers;
  if (filter === "ungrouped") {
    return workers.filter((w) => !w.groupId);
  }
  return workers.filter((w) => w.groupId === filter);
}

export function filterEnvironmentsByGroup(
  environments: EnvironmentSnapshot[],
  workers: WorkerSnapshot[],
  filter: GroupFilter,
): EnvironmentSnapshot[] {
  if (filter === "all") return environments;
  const allowed = new Set(
    filterWorkersByGroup(workers, filter).map((w) => w.name),
  );
  return environments.filter((e) => allowed.has(e.worker));
}
