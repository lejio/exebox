import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export type ExeboxDb = DatabaseSync;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS compute_groups (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  notes TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS worker_settings (
  hostname TEXT PRIMARY KEY NOT NULL,
  label TEXT,
  notes TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  group_id TEXT
);

CREATE TABLE IF NOT EXISTS usage_samples (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  worker TEXT NOT NULL,
  cpu_ratio REAL,
  ram_ratio REAL,
  disk_ratio REAL,
  env_count INTEGER
);

CREATE INDEX IF NOT EXISTS idx_usage_worker_ts ON usage_samples(worker, ts);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  kind TEXT NOT NULL,
  subject TEXT,
  payload TEXT
);

CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts);

CREATE TABLE IF NOT EXISTS environments (
  name TEXT PRIMARY KEY NOT NULL,
  instance_id TEXT NOT NULL,
  worker TEXT NOT NULL,
  instance_type TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_environments_instance_id
  ON environments(instance_id);
CREATE INDEX IF NOT EXISTS idx_environments_worker ON environments(worker);
`;

/** Migrate older environments rows that lack instance_id (backfill = name). */
function migrateEnvironments(db: DatabaseSync): void {
  const cols = db
    .prepare(`PRAGMA table_info(environments)`)
    .all() as Array<{ name?: string }>;
  if (cols.length === 0) return;
  const hasInstanceId = cols.some((c) => c.name === "instance_id");
  if (hasInstanceId) {
    db.exec(
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_environments_instance_id
       ON environments(instance_id)`,
    );
    return;
  }

  db.exec("BEGIN");
  try {
    db.exec(`
      CREATE TABLE environments_new (
        name TEXT PRIMARY KEY NOT NULL,
        instance_id TEXT NOT NULL,
        worker TEXT NOT NULL,
        instance_type TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO environments_new (name, instance_id, worker, instance_type, created_at, updated_at)
      SELECT name, name, worker, instance_type, created_at, updated_at FROM environments;
      DROP TABLE environments;
      ALTER TABLE environments_new RENAME TO environments;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_environments_instance_id
        ON environments(instance_id);
      CREATE INDEX IF NOT EXISTS idx_environments_worker ON environments(worker);
    `);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

/** Open (or create) the Exebox SQLite DB with WAL + schema. */
export function openDb(path: string): ExeboxDb {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(SCHEMA);
  migrateEnvironments(db);
  return db;
}

export const USAGE_RETENTION_MS = 14 * 24 * 60 * 60 * 1000;
export const USAGE_PRUNE_INTERVAL_MS = 60 * 60 * 1000;
