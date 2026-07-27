import type { ExeboxDb } from "../db.js";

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

function rowToEnv(row: Record<string, unknown>): RegisteredEnvironment | null {
  const name = typeof row.name === "string" ? row.name : "";
  const worker = typeof row.worker === "string" ? row.worker : "";
  const instanceId =
    typeof row.instanceId === "string" && row.instanceId.trim()
      ? row.instanceId.trim()
      : name;
  if (!name || !worker || !instanceId) return null;
  const env: RegisteredEnvironment = {
    name,
    instanceId,
    worker,
    createdAt:
      typeof row.createdAt === "string" && row.createdAt
        ? row.createdAt
        : new Date(0).toISOString(),
    updatedAt:
      typeof row.updatedAt === "string" && row.updatedAt
        ? row.updatedAt
        : new Date(0).toISOString(),
  };
  if (typeof row.instanceType === "string" && row.instanceType.trim()) {
    env.instanceType = row.instanceType.trim();
  }
  return env;
}

const SELECT_ENV = `SELECT name, instance_id AS instanceId, worker,
              instance_type AS instanceType,
              created_at AS createdAt, updated_at AS updatedAt
       FROM environments`;

export function listEnvironments(db: ExeboxDb): RegisteredEnvironment[] {
  const rows = db
    .prepare(`${SELECT_ENV} ORDER BY name ASC`)
    .all();
  const out: RegisteredEnvironment[] = [];
  for (const row of rows) {
    const env = rowToEnv(row as Record<string, unknown>);
    if (env) out.push(env);
  }
  return out;
}

export function upsertEnvironment(
  db: ExeboxDb,
  input: EnvironmentDesired,
): RegisteredEnvironment {
  const name = input.name.trim();
  const worker = input.worker.trim();
  const instanceId = (input.instanceId || name).trim();
  if (!name) throw new Error("environment name is required");
  if (!worker) throw new Error("environment worker is required");
  if (!instanceId) throw new Error("environment instanceId is required");
  const instanceType = input.instanceType?.trim() || null;
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO environments (name, instance_id, worker, instance_type, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(name) DO UPDATE SET
       instance_id = excluded.instance_id,
       worker = excluded.worker,
       instance_type = excluded.instance_type,
       updated_at = excluded.updated_at`,
  ).run(name, instanceId, worker, instanceType, now, now);

  const row = db.prepare(`${SELECT_ENV} WHERE name = ?`).get(name);
  const env = rowToEnv((row ?? {}) as Record<string, unknown>);
  if (!env) throw new Error(`failed to load environment '${name}' after upsert`);
  return env;
}

export function deleteEnvironment(db: ExeboxDb, name: string): boolean {
  const n = name.trim();
  if (!n) throw new Error("environment name is required");
  const result = db.prepare("DELETE FROM environments WHERE name = ?").run(n);
  return Number(result.changes ?? 0) > 0;
}

export type ReconcileResult = {
  environments: RegisteredEnvironment[];
  upserted: number;
  deleted: number;
};

export type ReconcileInput = {
  desired: EnvironmentDesired[];
  /**
   * When set, only delete registry rows whose `worker` is in this list
   * and whose name is absent from `desired`. Offline workers keep their rows.
   */
  scopeWorkers?: string[];
};

/**
 * Upsert all desired envs. Delete stale rows:
 * - If `scopeWorkers` is set: only among those workers
 * - Else: delete any registry name not in desired (full replace)
 */
export function reconcileEnvironments(
  db: ExeboxDb,
  input: EnvironmentDesired[] | ReconcileInput,
): ReconcileResult {
  const desiredList = Array.isArray(input) ? input : input.desired;
  const scopeWorkers = Array.isArray(input)
    ? undefined
    : input.scopeWorkers
        ?.map((w) => w.trim())
        .filter(Boolean);

  const byName = new Map<string, EnvironmentDesired>();
  for (const d of desiredList) {
    const name = d.name.trim();
    const worker = d.worker.trim();
    const instanceId = (d.instanceId || name).trim();
    if (!name || !worker || !instanceId) continue;
    byName.set(name, {
      name,
      instanceId,
      worker,
      instanceType: d.instanceType?.trim() || undefined,
    });
  }

  const existing = listEnvironments(db);
  const desiredNames = new Set(byName.keys());
  const scope =
    scopeWorkers && scopeWorkers.length > 0
      ? new Set(scopeWorkers)
      : null;
  let deleted = 0;
  let upserted = 0;

  db.exec("BEGIN");
  try {
    for (const env of existing) {
      if (desiredNames.has(env.name)) continue;
      if (scope && !scope.has(env.worker)) continue;
      db.prepare("DELETE FROM environments WHERE name = ?").run(env.name);
      deleted += 1;
    }

    const now = new Date().toISOString();
    const stmt = db.prepare(
      `INSERT INTO environments (name, instance_id, worker, instance_type, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(name) DO UPDATE SET
         instance_id = excluded.instance_id,
         worker = excluded.worker,
         instance_type = excluded.instance_type,
         updated_at = excluded.updated_at`,
    );
    for (const d of byName.values()) {
      const prev = existing.find((e) => e.name === d.name);
      const changed =
        !prev ||
        prev.worker !== d.worker ||
        prev.instanceId !== d.instanceId ||
        (prev.instanceType ?? "") !== (d.instanceType ?? "");
      stmt.run(
        d.name,
        d.instanceId,
        d.worker,
        d.instanceType ?? null,
        now,
        now,
      );
      if (changed) upserted += 1;
    }
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }

  return {
    environments: listEnvironments(db),
    upserted,
    deleted,
  };
}
