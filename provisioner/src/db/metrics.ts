import type { ExeboxDb } from "../db.js";
import { USAGE_RETENTION_MS } from "../db.js";

export type UsageSampleInput = {
  worker: string;
  cpuRatio?: number | null;
  ramRatio?: number | null;
  diskRatio?: number | null;
  envCount?: number | null;
};

export type UsageSample = {
  ts: number;
  worker: string;
  cpuRatio: number | null;
  ramRatio: number | null;
  diskRatio: number | null;
  envCount: number | null;
};

export function insertSamples(
  db: ExeboxDb,
  ts: number,
  samples: UsageSampleInput[],
): number {
  if (!samples.length) return 0;
  const insert = db.prepare(
    `INSERT INTO usage_samples (ts, worker, cpu_ratio, ram_ratio, disk_ratio, env_count)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  db.exec("BEGIN");
  try {
    let n = 0;
    for (const s of samples) {
      const worker = String(s.worker ?? "").trim();
      if (!worker) continue;
      insert.run(
        ts,
        worker,
        clampRatio(s.cpuRatio),
        clampRatio(s.ramRatio),
        clampRatio(s.diskRatio),
        typeof s.envCount === "number" && Number.isFinite(s.envCount)
          ? Math.max(0, Math.floor(s.envCount))
          : null,
      );
      n += 1;
    }
    db.exec("COMMIT");
    return n;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

function clampRatio(v: unknown): number | null {
  if (typeof v !== "number" || !Number.isFinite(v)) return null;
  return Math.min(1, Math.max(0, v));
}

export function queryHistory(
  db: ExeboxDb,
  opts: {
    worker?: string;
    from?: number;
    to?: number;
    limit?: number;
  } = {},
): UsageSample[] {
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 5000);
  const to = opts.to ?? Date.now();
  const from = opts.from ?? to - 24 * 60 * 60 * 1000;
  const worker = opts.worker?.trim();

  const rows = worker
    ? db
        .prepare(
          `SELECT ts, worker, cpu_ratio AS cpuRatio, ram_ratio AS ramRatio,
                  disk_ratio AS diskRatio, env_count AS envCount
           FROM usage_samples
           WHERE worker = ? AND ts >= ? AND ts <= ?
           ORDER BY ts DESC
           LIMIT ?`,
        )
        .all(worker, from, to, limit)
    : db
        .prepare(
          `SELECT ts, worker, cpuRatio, ramRatio, diskRatio, envCount FROM (
             SELECT ts, worker,
                    cpu_ratio AS cpuRatio, ram_ratio AS ramRatio,
                    disk_ratio AS diskRatio, env_count AS envCount,
                    ROW_NUMBER() OVER (PARTITION BY worker ORDER BY ts DESC) AS rn
             FROM usage_samples
             WHERE ts >= ? AND ts <= ?
           ) WHERE rn <= ?
           ORDER BY ts DESC`,
        )
        .all(from, to, limit);

  // Return chronological ascending for sparkline hydrate
  const out: UsageSample[] = [];
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    out.push({
      ts: Number(row.ts),
      worker: String(row.worker ?? ""),
      cpuRatio: numOrNull(row.cpuRatio),
      ramRatio: numOrNull(row.ramRatio),
      diskRatio: numOrNull(row.diskRatio),
      envCount:
        typeof row.envCount === "number" && Number.isFinite(row.envCount)
          ? row.envCount
          : row.envCount == null
            ? null
            : Number(row.envCount),
    });
  }
  return out;
}

function numOrNull(v: unknown): number | null {
  if (typeof v !== "number" || !Number.isFinite(v)) return null;
  return v;
}

/** Delete samples older than retention; returns rows deleted. */
export function pruneOlderThan(
  db: ExeboxDb,
  olderThanMs: number = Date.now() - USAGE_RETENTION_MS,
): number {
  const result = db
    .prepare("DELETE FROM usage_samples WHERE ts < ?")
    .run(olderThanMs);
  return result.changes;
}
