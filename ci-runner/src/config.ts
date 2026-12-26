import { readFileSync } from "node:fs";

/** One Incus server that can run jobs. */
export type WorkerConfig = {
  name: string;
  endpoint: string;
  /** SHA-256 of the server certificate, lowercase hex. */
  fingerprint: string;
  arch: "x64" | "arm64";
  isolation: "container" | "virtual-machine";
  /** Jobs this worker runs at once. */
  slots: number;
};

export type Config = {
  port: number;
  repo: string;
  org: string;
  label: string;
  workflows: string[];
  events: string[];
  maxAgeMs: number;
  idleMs: number;
  tickMs: number;
  sampleMs: number;
  readyTimeoutMs: number;
  webhookSecret: string;
  /** SHA-256 of the telemetry token, or null to turn telemetry off. */
  telemetryTokenHash: string | null;
  /** SHA-256 of the token that may change machine choices, or null for none. */
  controlTokenHash: string | null;
  /** Where the machine choices are kept. Needed for the control token. */
  switchesFile: string | null;
  /** Where job history survives a restart, or null to keep it in memory. */
  historyFile: string | null;
  workers: WorkerConfig[];
  github: {
    apiUrl: string;
    appId: string;
    installationId: string;
    privateKey: string;
    runnerGroupId: number;
  };
  incus: {
    cert: Buffer;
    key: Buffer;
    project: string;
    image: string;
  };
};

type Env = Record<string, string | undefined>;

function required(env: Env, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function positiveInt(env: Env, name: string, fallback: number): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) {
    throw new Error(`${name} must be a positive integer`);
  }
  return n;
}

function list(env: Env, name: string, fallback: string): string[] {
  return (env[name]?.trim() || fallback)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function parseWorkers(json: string): WorkerConfig[] {
  const rows: unknown = JSON.parse(json);
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error("the workers file must be a non-empty JSON array");
  }
  const names = new Set<string>();
  return rows.map((row: Record<string, unknown>) => {
    const name = String(row.name ?? "");
    const bad = (what: string) => new Error(`worker '${name}': ${what}`);
    if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) throw bad("invalid name");
    if (names.has(name)) throw bad("listed twice");
    names.add(name);
    const endpoint = String(row.endpoint ?? "").replace(/\/$/, "");
    if (!endpoint.startsWith("https://")) throw bad("endpoint must be https");
    const fingerprint = String(row.fingerprint ?? "")
      .replace(/:/g, "")
      .toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(fingerprint)) {
      throw bad("fingerprint must be a SHA-256 hex value");
    }
    const { arch, isolation, slots } = row;
    if (arch !== "x64" && arch !== "arm64") throw bad("arch must be x64 or arm64");
    if (isolation !== "container" && isolation !== "virtual-machine") {
      throw bad("isolation must be container or virtual-machine");
    }
    if (typeof slots !== "number" || !Number.isInteger(slots) || slots < 0) {
      throw bad("slots must be 0 or more");
    }
    return { name, endpoint, fingerprint, arch, isolation, slots };
  });
}

/** Reads a `sha256:<hex>` line, so the token itself is not kept on the hub. */
function tokenHash(env: Env, name: string): string | null {
  const file = env[name]?.trim();
  if (!file) return null;
  const match = /^sha256:([0-9a-f]{64})$/.exec(readFileSync(file, "utf8").trim());
  if (!match) throw new Error(`the file in ${name} must hold sha256:<hex>`);
  return match[1]!;
}

export function loadConfig(env: Env = process.env): Config {
  const repo = required(env, "EXEBOX_CI_REPO");
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) {
    throw new Error("EXEBOX_CI_REPO must look like owner/name");
  }
  const webhookSecret = readFileSync(
    required(env, "EXEBOX_CI_WEBHOOK_SECRET_FILE"),
    "utf8",
  ).trim();
  if (webhookSecret.length < 32) {
    throw new Error("the webhook secret must be at least 32 characters");
  }
  const telemetryTokenHash = tokenHash(env, "EXEBOX_CI_TELEMETRY_TOKEN_FILE");
  const controlTokenHash = tokenHash(env, "EXEBOX_CI_CONTROL_TOKEN_FILE");
  const switchesFile = env.EXEBOX_CI_SWITCHES_FILE?.trim() || null;
  if (controlTokenHash && controlTokenHash === telemetryTokenHash) {
    throw new Error("the control and telemetry tokens must be different");
  }
  if (controlTokenHash && !switchesFile) {
    throw new Error("the control token needs EXEBOX_CI_SWITCHES_FILE");
  }

  return {
    port: positiveInt(env, "EXEBOX_CI_PORT", 3090),
    repo,
    org: repo.split("/")[0]!,
    label: (env.EXEBOX_CI_LABEL?.trim() || "exebox").toLowerCase(),
    workflows: list(env, "EXEBOX_CI_WORKFLOWS", ".github/workflows/ci.yml"),
    events: list(env, "EXEBOX_CI_EVENTS", "push,pull_request"),
    maxAgeMs: positiveInt(env, "EXEBOX_CI_MAX_AGE_SEC", 40 * 60) * 1000,
    idleMs: positiveInt(env, "EXEBOX_CI_IDLE_SEC", 10 * 60) * 1000,
    tickMs: positiveInt(env, "EXEBOX_CI_TICK_SEC", 60) * 1000,
    sampleMs: positiveInt(env, "EXEBOX_CI_SAMPLE_SEC", 15) * 1000,
    readyTimeoutMs:
      positiveInt(env, "EXEBOX_CI_READY_TIMEOUT_SEC", 5 * 60) * 1000,
    webhookSecret,
    telemetryTokenHash,
    controlTokenHash,
    switchesFile,
    historyFile: env.EXEBOX_CI_HISTORY_FILE?.trim() || null,
    workers: parseWorkers(
      readFileSync(required(env, "EXEBOX_CI_WORKERS_FILE"), "utf8"),
    ),
    github: {
      apiUrl: (
        env.EXEBOX_CI_GITHUB_API_URL?.trim() || "https://api.github.com"
      ).replace(/\/$/, ""),
      appId: required(env, "EXEBOX_CI_APP_ID"),
      installationId: required(env, "EXEBOX_CI_INSTALLATION_ID"),
      privateKey: readFileSync(required(env, "EXEBOX_CI_APP_KEY_FILE"), "utf8"),
      runnerGroupId: positiveInt(env, "EXEBOX_CI_RUNNER_GROUP_ID", 1),
    },
    incus: {
      cert: readFileSync(required(env, "EXEBOX_CI_INCUS_CERT_FILE")),
      key: readFileSync(required(env, "EXEBOX_CI_INCUS_KEY_FILE")),
      project: env.EXEBOX_CI_INCUS_PROJECT?.trim() || "exebox-ci",
      image: env.EXEBOX_CI_IMAGE?.trim() || "ci-runner",
    },
  };
}
