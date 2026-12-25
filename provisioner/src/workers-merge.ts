import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import type { FleetHost, FleetRegistry } from "./providers/types.js";

export type WorkerEntry = {
  name: string;
  endpoint: string;
  provider: string;
  arch: string;
  kvm?: boolean;
  fingerprint?: string;
};

/** Read a fingerprint file written by the incus role. Undefined unless valid. */
export function readFingerprintFile(path: string): string | undefined {
  if (!existsSync(path)) return undefined;
  const fp = readFileSync(path, "utf8").trim().replace(/:/g, "").toLowerCase();
  return /^[0-9a-f]{64}$/.test(fp) ? fp : undefined;
}

/** Merge existing workers JSON with fleet worker hosts (by name). Atomic write. */
export function mergeWorkersJson(opts: {
  workersPath: string;
  fleet: FleetRegistry;
  endpointHost: string;
  /** Freshly read fingerprints by worker name; others keep their current one. */
  fingerprints?: Record<string, string>;
}): WorkerEntry[] {
  let existing: WorkerEntry[] = [];
  if (existsSync(opts.workersPath)) {
    const raw = readFileSync(opts.workersPath, "utf8").trim();
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) {
        throw new Error("incus-workers.json must be a JSON array");
      }
      existing = parsed.map((row, i) => {
        if (!row || typeof row !== "object") {
          throw new Error(`incus-workers.json[${i}] invalid`);
        }
        const r = row as Record<string, unknown>;
        const name = String(r.name ?? "");
        const endpoint = String(r.endpoint ?? "");
        if (!name || !endpoint) {
          throw new Error(`incus-workers.json[${i}] requires name and endpoint`);
        }
        return {
          name,
          endpoint: endpoint.replace(/\/$/, ""),
          provider: String(r.provider ?? "unknown"),
          arch: String(r.arch ?? "amd64"),
          kvm: r.kvm === true || r.kvm === "yes" || r.kvm === "true",
          fingerprint:
            typeof r.fingerprint === "string" ? r.fingerprint : undefined,
        };
      });
    }
  }

  const byName = new Map(existing.map((w) => [w.name, w]));
  for (const h of opts.fleet.hosts) {
    if (h.role !== "worker") continue;
    if (h.proxy_port === 8443) {
      throw new Error(`Host ${h.name} cannot use proxy port 8443`);
    }
    const endpoint = `https://${opts.endpointHost}:${h.proxy_port}`;
    const prev = byName.get(h.name);
    const kvm =
      typeof (h as FleetHost & { kvm?: boolean }).kvm === "boolean"
        ? (h as FleetHost & { kvm?: boolean }).kvm
        : prev?.kvm;
    byName.set(h.name, {
      name: h.name,
      endpoint,
      provider: h.provider || "custom",
      arch: h.arch || "amd64",
      kvm: kvm === true,
      fingerprint: opts.fingerprints?.[h.name] ?? prev?.fingerprint,
    });
  }

  return [...byName.values()];
}

export function atomicWriteWorkersJson(
  path: string,
  workers: WorkerEntry[],
): void {
  mkdirSync(dirname(path), { recursive: true });
  const payload = `${JSON.stringify(workers, null, 2)}\n`;
  JSON.parse(payload);
  // In-place write so Docker file bind-mounts see runtime updates.
  writeFileSync(path, payload, { mode: 0o640 });
}

/** Read workers JSON array (empty if missing). */
export function loadWorkersJson(path: string): WorkerEntry[] {
  if (!existsSync(path)) return [];
  const raw = readFileSync(path, "utf8").trim();
  if (!raw) return [];
  const parsed = JSON.parse(raw) as unknown;
  if (!Array.isArray(parsed)) {
    throw new Error("incus-workers.json must be a JSON array");
  }
  return parsed.map((row, i) => {
    if (!row || typeof row !== "object") {
      throw new Error(`incus-workers.json[${i}] invalid`);
    }
    const r = row as Record<string, unknown>;
    const name = String(r.name ?? "");
    const endpoint = String(r.endpoint ?? "");
    if (!name || !endpoint) {
      throw new Error(`incus-workers.json[${i}] requires name and endpoint`);
    }
    return {
      name,
      endpoint: endpoint.replace(/\/$/, ""),
      provider: String(r.provider ?? "unknown"),
      arch: String(r.arch ?? "amd64"),
      kvm: r.kvm === true || r.kvm === "yes" || r.kvm === "true",
      fingerprint:
        typeof r.fingerprint === "string" ? r.fingerprint : undefined,
    };
  });
}

/** Remove one worker by name. Returns false if not present. */
export function removeWorkerEntry(
  path: string,
  name: string,
): boolean {
  const workers = loadWorkersJson(path);
  const next = workers.filter((w) => w.name !== name);
  if (next.length === workers.length) return false;
  atomicWriteWorkersJson(path, next);
  return true;
}
