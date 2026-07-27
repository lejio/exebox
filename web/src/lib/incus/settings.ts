import { readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";

export type WorkerSettings = {
  label?: string;
  notes?: string;
  enabled?: boolean;
  groupId?: string;
};

const SOCK =
  process.env.EXEBOX_PROVISIONER_SOCK?.trim() ||
  "/run/exebox/provisioner.sock";

function normalizeMap(
  workers: Record<string, unknown> | undefined,
): Record<string, WorkerSettings> {
  if (!workers || typeof workers !== "object") return {};
  const out: Record<string, WorkerSettings> = {};
  for (const [name, row] of Object.entries(workers)) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const settings: WorkerSettings = {};
    if (typeof r.label === "string" && r.label.trim()) {
      settings.label = r.label.trim();
    }
    if (typeof r.notes === "string" && r.notes.trim()) {
      settings.notes = r.notes.trim();
    }
    if (typeof r.enabled === "boolean") {
      settings.enabled = r.enabled;
    }
    if (typeof r.groupId === "string" && r.groupId.trim()) {
      settings.groupId = r.groupId.trim();
    }
    if (Object.keys(settings).length > 0) out[name] = settings;
  }
  return out;
}

function loadWorkerSettingsFromFile(): Record<string, WorkerSettings> {
  const filePath = process.env.INCUS_WORKER_SETTINGS_FILE?.trim();
  if (!filePath) return {};
  let raw: string;
  try {
    raw = readFileSync(filePath, "utf8").trim();
  } catch {
    return {};
  }
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as { workers?: Record<string, unknown> };
    return normalizeMap(parsed?.workers);
  } catch {
    return {};
  }
}

function loadWorkerSettingsFromProvisioner(): Promise<
  Record<string, WorkerSettings>
> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        socketPath: SOCK,
        path: "/workers/settings",
        method: "GET",
        headers: { "Content-Type": "application/json" },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf8");
          try {
            const data = raw
              ? (JSON.parse(raw) as {
                  settings?: Record<string, unknown>;
                  error?: string;
                })
              : {};
            if ((res.statusCode ?? 500) >= 400) {
              reject(new Error(data.error || `settings failed (${res.statusCode})`));
              return;
            }
            resolve(normalizeMap(data.settings));
          } catch (e) {
            reject(e);
          }
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

/**
 * Prefer provisioner SQLite overlays; fall back to INCUS_WORKER_SETTINGS_FILE
 * for local/dev when the socket is unavailable.
 */
export async function loadWorkerSettings(): Promise<
  Record<string, WorkerSettings>
> {
  try {
    return await loadWorkerSettingsFromProvisioner();
  } catch {
    return loadWorkerSettingsFromFile();
  }
}
