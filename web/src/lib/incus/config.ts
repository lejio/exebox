import { readFileSync } from "node:fs";
import type { IncusWorkerConfig } from "./types";
import { loadFleetWorkerNames } from "./fleet";
import { loadWorkerSettings } from "./settings";

function inferProvider(name: string): string {
  if (name.includes("contabo")) return "contabo";
  if (name.includes("oci")) return "oci";
  if (name.includes("gcp") || name.includes("google")) return "gcp";
  if (name.includes("aws") || name.includes("amazon")) return "aws";
  if (name.includes("azure")) return "azure";
  return "unknown";
}

/**
 * Load worker remotes from INCUS_WORKERS (JSON array) or INCUS_WORKERS_FILE,
 * then merge UI overlays from the provisioner (SQLite) or settings file fallback.
 */
export async function loadWorkers(): Promise<IncusWorkerConfig[]> {
  const filePath = process.env.INCUS_WORKERS_FILE?.trim();
  let raw = process.env.INCUS_WORKERS?.trim();
  if (!raw && filePath) {
    raw = readFileSync(filePath, "utf8").trim();
  }
  if (!raw) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("INCUS_WORKERS must be valid JSON");
  }

  if (!Array.isArray(parsed)) {
    throw new Error("INCUS_WORKERS must be a JSON array");
  }

  const settings = await loadWorkerSettings();
  const fleetNames = loadFleetWorkerNames();

  return parsed.map((item, i) => {
    if (!item || typeof item !== "object") {
      throw new Error(`INCUS_WORKERS[${i}] must be an object`);
    }
    const row = item as Record<string, unknown>;
    const name = String(row.name ?? "");
    const endpoint = String(row.endpoint ?? "");
    if (!name || !endpoint) {
      throw new Error(`INCUS_WORKERS[${i}] requires name and endpoint`);
    }
    const overlay = settings[name];
    return {
      name,
      endpoint: endpoint.replace(/\/$/, ""),
      fingerprint:
        typeof row.fingerprint === "string" && row.fingerprint
          ? row.fingerprint.replace(/:/g, "").toLowerCase()
          : undefined,
      provider:
        (row.provider as IncusWorkerConfig["provider"]) ?? inferProvider(name),
      arch: typeof row.arch === "string" ? row.arch : undefined,
      kvm:
        typeof row.kvm === "boolean"
          ? row.kvm
          : row.kvm === "yes" || row.kvm === "true" || row.kvm === 1,
      label: overlay?.label,
      notes: overlay?.notes,
      enabled: overlay?.enabled !== false,
      groupId: overlay?.groupId,
      removable: fleetNames.has(name),
    };
  });
}

export function loadClientMaterial(): {
  cert: Buffer;
  key: Buffer;
} {
  const certPath = process.env.INCUS_CLIENT_CERT;
  const keyPath = process.env.INCUS_CLIENT_KEY;
  if (!certPath || !keyPath) {
    throw new Error("INCUS_CLIENT_CERT and INCUS_CLIENT_KEY are required");
  }
  return {
    cert: readFileSync(certPath),
    key: readFileSync(keyPath),
  };
}

export function streamIntervalMs(): number {
  const n = Number(process.env.INCUS_POLL_MS ?? "2000");
  if (!Number.isFinite(n) || n < 500) return 2000;
  return Math.min(n, 30_000);
}
