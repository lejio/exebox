import { loadClientMaterial, loadWorkers } from "./config";
import { requestIncus } from "./http";
import {
  filterEnvironmentsByRegistry,
  isAssignableEnvironment,
  mapEnvironment,
  mapWorkerSnapshot,
  preferredPoolName,
} from "./map";
import { reconcileEnvironments } from "@/lib/provisioner/client";
import type {
  DashboardSnapshot,
  EnvironmentSnapshot,
  IncusInstance,
  IncusInstanceState,
  IncusResources,
  IncusStoragePool,
  IncusStoragePoolResources,
  IncusWorkerConfig,
  WorkerSnapshot,
} from "./types";

function queryIncus<T>(
  worker: IncusWorkerConfig,
  path: string,
  cert: Buffer,
  key: Buffer,
) {
  return requestIncus<T>(worker, path, cert, key);
}

type WorkerFetchResult = {
  worker: WorkerSnapshot;
  environments: EnvironmentSnapshot[];
  /** Assignable Running/Ready candidates for SQLite reconcile. */
  desired: Array<{
    name: string;
    instanceId: string;
    worker: string;
    instanceType?: string;
  }>;
};

async function fetchWorker(
  worker: IncusWorkerConfig,
  cert: Buffer,
  key: Buffer,
): Promise<WorkerFetchResult> {
  const [resourcesRes, poolsRes, instancesRes] = await Promise.all([
    queryIncus<IncusResources>(worker, "/1.0/resources", cert, key),
    queryIncus<IncusStoragePool[]>(
      worker,
      "/1.0/storage-pools?recursion=1",
      cert,
      key,
    ),
    queryIncus<IncusInstance[]>(
      worker,
      "/1.0/instances?recursion=1",
      cert,
      key,
    ),
  ]);

  if (!resourcesRes.ok && !instancesRes.ok) {
    return {
      worker: mapWorkerSnapshot({
        worker,
        online: false,
        error: resourcesRes.ok ? instancesRes.error : resourcesRes.error,
        registeredRunningCount: 0,
      }),
      environments: [],
      desired: [],
    };
  }

  const pools = poolsRes.ok ? poolsRes.data : undefined;
  const poolName = preferredPoolName(pools);
  const poolResourcesRes = await queryIncus<IncusStoragePoolResources>(
    worker,
    `/1.0/storage-pools/${encodeURIComponent(poolName)}/resources`,
    cert,
    key,
  );

  const instances = instancesRes.ok ? instancesRes.data : [];
  const running = instances.filter((i) => {
    const s = (i.status ?? "").toLowerCase();
    return s === "running" || s === "ready";
  });

  const states = await Promise.all(
    running.map(async (inst) => {
      const st = await queryIncus<IncusInstanceState>(
        worker,
        `/1.0/instances/${encodeURIComponent(inst.name)}/state`,
        cert,
        key,
      );
      return { inst, state: st.ok ? st.data : undefined };
    }),
  );

  const environments = states
    .map(({ inst, state }) =>
      mapEnvironment({ worker: worker.name, instance: inst, state }),
    )
    .filter((e): e is EnvironmentSnapshot => e !== null);

  const desired = running
    .filter((inst) => isAssignableEnvironment(inst))
    .map((inst) => {
      const cfg = inst.config ?? inst.expanded_config ?? {};
      const alias =
        typeof cfg["user.exebox.name"] === "string" &&
        cfg["user.exebox.name"].trim()
          ? cfg["user.exebox.name"].trim()
          : inst.name;
      return {
        name: alias,
        instanceId: inst.name,
        worker: worker.name,
        instanceType: inst.type,
      };
    });

  return {
    worker: mapWorkerSnapshot({
      worker,
      online: true,
      error:
        !resourcesRes.ok ||
        !poolsRes.ok ||
        !poolResourcesRes.ok ||
        !instancesRes.ok
          ? [
              !resourcesRes.ok ? resourcesRes.error : null,
              !poolsRes.ok ? poolsRes.error : null,
              !poolResourcesRes.ok ? poolResourcesRes.error : null,
              !instancesRes.ok ? instancesRes.error : null,
            ]
              .filter(Boolean)
              .join("; ")
          : undefined,
      resources: resourcesRes.ok ? resourcesRes.data : undefined,
      pools,
      poolName,
      poolResources: poolResourcesRes.ok ? poolResourcesRes.data : undefined,
      instances: instancesRes.ok ? instancesRes.data : undefined,
      // Filled after registry filter in collectDashboardSnapshot.
      registeredRunningCount: 0,
    }),
    environments,
    desired,
  };
}

export async function collectDashboardSnapshot(): Promise<DashboardSnapshot> {
  const workers = await loadWorkers();
  if (workers.length === 0) {
    return { ts: Date.now(), workers: [], environments: [] };
  }

  let cert: Buffer;
  let key: Buffer;
  try {
    ({ cert, key } = loadClientMaterial());
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ts: Date.now(),
      workers: workers.map((w) =>
        mapWorkerSnapshot({
          worker: w,
          online: false,
          error: w.enabled === false ? undefined : message,
          registeredRunningCount: 0,
        }),
      ),
      environments: [],
    };
  }

  const results = await Promise.all(
    workers.map(async (w) => {
      if (w.enabled === false) {
        return {
          worker: mapWorkerSnapshot({
            worker: w,
            online: false,
            error: "Paused",
            registeredRunningCount: 0,
          }),
          environments: [] as EnvironmentSnapshot[],
          desired: [] as Array<{
            name: string;
            instanceId: string;
            worker: string;
            instanceType?: string;
          }>,
        };
      }
      return fetchWorker(w, cert, key);
    }),
  );

  const desired = results.flatMap((r) => r.desired);
  const scopeWorkers = results
    .filter((r) => r.worker.online && r.worker.enabled)
    .map((r) => r.worker.name);

  let registered = desired.map((d) => ({
    name: d.name,
    instanceId: d.instanceId,
  }));
  try {
    const rows = await reconcileEnvironments(desired, scopeWorkers);
    // Show live assignable envs that are in the registry (includes offline-worker rows
    // kept in SQLite, but those won't match live environments from this poll).
    registered = rows.map((e) => ({
      name: e.name,
      instanceId: e.instanceId,
    }));
  } catch {
    // Local/dev without provisioner: fall back to assignable Incus set.
  }

  const environments = filterEnvironmentsByRegistry(
    results.flatMap((r) => r.environments),
    registered,
  );

  const countByWorker = new Map<string, number>();
  for (const env of environments) {
    countByWorker.set(env.worker, (countByWorker.get(env.worker) ?? 0) + 1);
  }

  const workerSnapshots = results.map((r) => ({
    ...r.worker,
    runningCount: countByWorker.get(r.worker.name) ?? 0,
  }));

  return {
    ts: Date.now(),
    workers: workerSnapshots,
    environments,
  };
}
