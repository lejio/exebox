import type { ExeboxDb } from "../db.js";
import type {
  WorkerSettings,
  WorkerSettingsFile,
} from "../worker-settings.js";

export function loadWorkerSettingsFromDb(db: ExeboxDb): WorkerSettingsFile {
  const rows = db
    .prepare(
      `SELECT hostname, label, notes, enabled, group_id AS groupId
       FROM worker_settings`,
    )
    .all();
  const workers: Record<string, WorkerSettings> = {};
  for (const row of rows) {
    const hostname = typeof row.hostname === "string" ? row.hostname : "";
    if (!hostname) continue;
    const settings: WorkerSettings = {};
    if (typeof row.label === "string" && row.label.trim()) {
      settings.label = row.label.trim();
    }
    if (typeof row.notes === "string" && row.notes.trim()) {
      settings.notes = row.notes.trim();
    }
    // enabled=1 is the default (omit); only store false as enabled: false
    if (row.enabled === 0 || row.enabled === false) {
      settings.enabled = false;
    }
    if (typeof row.groupId === "string" && row.groupId.trim()) {
      settings.groupId = row.groupId.trim();
    }
    if (Object.keys(settings).length > 0) {
      workers[hostname] = settings;
    }
  }
  return { workers };
}

export function saveWorkerSettingsToDb(
  db: ExeboxDb,
  file: WorkerSettingsFile,
): void {
  db.exec("BEGIN");
  try {
    db.prepare("DELETE FROM worker_settings").run();
    const insert = db.prepare(
      `INSERT INTO worker_settings (hostname, label, notes, enabled, group_id)
       VALUES (?, ?, ?, ?, ?)`,
    );
    for (const [hostname, s] of Object.entries(file.workers)) {
      insert.run(
        hostname,
        s.label ?? null,
        s.notes ?? null,
        s.enabled === false ? 0 : 1,
        s.groupId ?? null,
      );
    }
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

export function countWorkerSettings(db: ExeboxDb): number {
  const row = db.prepare("SELECT COUNT(*) AS n FROM worker_settings").get();
  return typeof row?.n === "number" ? row.n : Number(row?.n ?? 0);
}

/** Clear group_id for all workers referencing a deleted group. */
export function clearGroupIdFromWorkers(db: ExeboxDb, groupId: string): void {
  db.prepare(
    `UPDATE worker_settings SET group_id = NULL WHERE group_id = ?`,
  ).run(groupId);
}
