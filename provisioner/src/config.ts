import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type ProvisionerConfig = {
  socketPath: string;
  dbPath: string;
  fleetPath: string;
  workersJsonPath: string;
  workerSettingsPath: string;
  computeGroupsPath: string;
  mailConfigPath: string;
  fleetInventoryPath: string;
  jobsDir: string;
  providersDir: string;
  sshPrivateKeyPath: string;
  sshPublicKeyPath: string;
  ansibleDir: string;
  ansibleInventoryTf: string;
  endpointHost: string;
  proxyPortMin: number;
  proxyPortMax: number;
  dryRun: boolean;
};

function env(name: string, fallback?: string): string {
  const v = process.env[name]?.trim();
  if (v) return v;
  if (fallback !== undefined) return fallback;
  throw new Error(`Missing required env ${name}`);
}

export function loadConfig(): ProvisionerConfig {
  const root = process.env.EXEBOX_PROVISIONER_ROOT?.trim() || "/etc/exebox/provisioner";
  return {
    socketPath: env("EXEBOX_PROVISIONER_SOCK", "/run/exebox/provisioner.sock"),
    dbPath: env("EXEBOX_DB_PATH", "/var/lib/exebox/exebox.db"),
    fleetPath: env("EXEBOX_FLEET_PATH", "/etc/exebox/fleet/hosts.json"),
    workersJsonPath: env(
      "EXEBOX_WORKERS_JSON",
      "/etc/exebox/incus-workers.json",
    ),
    workerSettingsPath: env(
      "EXEBOX_WORKER_SETTINGS",
      "/etc/exebox/worker-settings.json",
    ),
    computeGroupsPath: env(
      "EXEBOX_COMPUTE_GROUPS",
      "/etc/exebox/compute-groups.json",
    ),
    mailConfigPath: env("EXEBOX_MAIL_CONFIG", "/etc/exebox/mail.json"),
    fleetInventoryPath: env(
      "EXEBOX_FLEET_INVENTORY",
      "/etc/exebox/fleet/hosts.yml",
    ),
    jobsDir: env("EXEBOX_JOBS_DIR", "/var/lib/exebox/provisioner/jobs"),
    providersDir: env("EXEBOX_PROVIDERS_DIR", join(root, "providers")),
    sshPrivateKeyPath: env(
      "EXEBOX_SSH_KEY",
      join(root, "ssh", "id_ed25519"),
    ),
    sshPublicKeyPath: env(
      "EXEBOX_SSH_PUBKEY",
      join(root, "ssh", "id_ed25519.pub"),
    ),
    ansibleDir: env("EXEBOX_ANSIBLE_DIR", "/opt/exebox/ansible"),
    ansibleInventoryTf: env(
      "EXEBOX_TF_INVENTORY",
      "/opt/exebox/ansible/inventory/hosts.yml",
    ),
    endpointHost: env("EXEBOX_INCUS_ENDPOINT_HOST", "gerbil"),
    proxyPortMin: Number(env("EXEBOX_PROXY_PORT_MIN", "9443")),
    proxyPortMax: Number(env("EXEBOX_PROXY_PORT_MAX", "9452")),
    dryRun: process.env.EXEBOX_PROVISIONER_DRY_RUN === "1",
  };
}

/** Read KEY=VALUE file; missing file → empty object. */
export function readEnvFile(path: string): Record<string, string> {
  if (!existsSync(path)) return {};
  const out: Record<string, string> = {};
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const i = t.indexOf("=");
    if (i < 0) continue;
    const k = t.slice(0, i).trim();
    let v = t.slice(i + 1).trim();
    if (
      (v.startsWith('"') && v.endsWith('"')) ||
      (v.startsWith("'") && v.endsWith("'"))
    ) {
      v = v.slice(1, -1);
    }
    out[k] = v;
  }
  return out;
}

export function providerEnvPath(providersDir: string, id: string): string {
  return join(providersDir, `${id}.env`);
}
