import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";

/** Per-worker UI overlay (survives Ansible regenerating incus-workers.json). */
export type WorkerSettings = {
  /** Display name in the dashboard; inventory hostname stays stable. */
  label?: string;
  /** Freeform operator notes. */
  notes?: string;
  /** When false, dashboard skips Incus polling and shows the worker as paused. */
  enabled?: boolean;
  /** Optional compute group id from hub SQLite. */
  groupId?: string;
};

export type WorkerSettingsFile = {
  workers: Record<string, WorkerSettings>;
};

export const EMPTY_SETTINGS: WorkerSettingsFile = { workers: {} };

export function loadWorkerSettings(path: string): WorkerSettingsFile {
  if (!existsSync(path)) return { workers: {} };
  const raw = readFileSync(path, "utf8").trim();
  if (!raw) return { workers: {} };
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== "object") {
    throw new Error(`Invalid worker settings at ${path}`);
  }
  const workers = (parsed as WorkerSettingsFile).workers;
  if (!workers || typeof workers !== "object" || Array.isArray(workers)) {
    throw new Error(`Invalid worker settings at ${path}: workers map required`);
  }
  const out: Record<string, WorkerSettings> = {};
  for (const [name, row] of Object.entries(workers)) {
    if (!row || typeof row !== "object") continue;
    out[name] = normalizeSettings(row as Record<string, unknown>);
  }
  return { workers: out };
}

export function saveWorkerSettings(
  path: string,
  file: WorkerSettingsFile,
): void {
  mkdirSync(dirname(path), { recursive: true });
  const payload = `${JSON.stringify(file, null, 2)}\n`;
  // Validate, then write in-place so Docker file bind-mounts see updates
  // (renameSync swaps the inode and leaves the container on the old file).
  JSON.parse(payload);
  writeFileSync(path, payload, { mode: 0o644 });
}

function normalizeSettings(row: Record<string, unknown>): WorkerSettings {
  const out: WorkerSettings = {};
  if (typeof row.label === "string") {
    const label = row.label.trim();
    if (label) out.label = label;
  }
  if (typeof row.notes === "string") {
    const notes = row.notes.trim();
    if (notes) out.notes = notes;
  }
  if (typeof row.enabled === "boolean") {
    out.enabled = row.enabled;
  }
  if (typeof row.groupId === "string") {
    const groupId = row.groupId.trim();
    if (groupId) out.groupId = groupId;
  }
  return out;
}

export type WorkerSettingsPatch = {
  label?: string | null;
  notes?: string | null;
  enabled?: boolean;
  groupId?: string | null;
};

/** Merge a patch into one worker; empty/null fields clear optional strings. */
export function applyWorkerSettingsPatch(
  file: WorkerSettingsFile,
  name: string,
  patch: WorkerSettingsPatch,
): WorkerSettingsFile {
  const prev = file.workers[name] ?? {};
  const next: WorkerSettings = { ...prev };

  if ("label" in patch) {
    if (patch.label === null || patch.label === undefined) {
      delete next.label;
    } else {
      const label = String(patch.label).trim();
      if (!label) delete next.label;
      else next.label = label;
    }
  }

  if ("notes" in patch) {
    if (patch.notes === null || patch.notes === undefined) {
      delete next.notes;
    } else {
      const notes = String(patch.notes).trim();
      if (!notes) delete next.notes;
      else next.notes = notes;
    }
  }

  if ("enabled" in patch && typeof patch.enabled === "boolean") {
    if (patch.enabled) delete next.enabled;
    else next.enabled = false;
  }

  if ("groupId" in patch) {
    if (patch.groupId === null || patch.groupId === undefined) {
      delete next.groupId;
    } else {
      const groupId = String(patch.groupId).trim();
      if (!groupId) delete next.groupId;
      else next.groupId = groupId;
    }
  }

  const workers = { ...file.workers };
  if (Object.keys(next).length === 0) {
    delete workers[name];
  } else {
    workers[name] = next;
  }
  return { workers };
}

/** Drop settings for one worker (no-op if absent). */
export function clearWorkerSettings(
  file: WorkerSettingsFile,
  name: string,
): WorkerSettingsFile {
  if (!(name in file.workers)) return file;
  const workers = { ...file.workers };
  delete workers[name];
  return { workers };
}

export function listKnownWorkerNames(workersJsonPath: string): string[] {
  if (!existsSync(workersJsonPath)) return [];
  const raw = readFileSync(workersJsonPath, "utf8").trim();
  if (!raw) return [];
  const parsed = JSON.parse(raw) as unknown;
  if (!Array.isArray(parsed)) {
    throw new Error("incus-workers.json must be a JSON array");
  }
  return parsed.map((row, i) => {
    if (!row || typeof row !== "object") {
      throw new Error(`incus-workers.json[${i}] invalid`);
    }
    const name = String((row as Record<string, unknown>).name ?? "");
    if (!name) throw new Error(`incus-workers.json[${i}] requires name`);
    return name;
  });
}
