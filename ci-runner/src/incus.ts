import { X509Certificate } from "node:crypto";
import https from "node:https";
import type { Duplex } from "node:stream";
import tls from "node:tls";
import type { Config, WorkerConfig } from "./config.js";

/** A container or VM that runs one job. */
export type Sandbox = {
  name: string;
  status: string;
  createdAt: number;
  runnerId: number | null;
};

export type Usage = {
  /** CPU time used since the sandbox started. */
  cpuNs: number;
  memoryBytes: number;
};

export type HostLoad = {
  cpus: number;
  load1: number | null;
  memoryTotalBytes: number;
  memoryUsedBytes: number;
};

export interface SandboxHost {
  list(): Promise<Sandbox[]>;
  usage(name: string): Promise<Usage>;
  load(): Promise<HostLoad>;
  create(name: string, createdAt: number): Promise<void>;
  /** Resolves once commands can run in the guest. */
  waitReady(name: string): Promise<void>;
  setRunnerId(name: string, id: number): Promise<void>;
  /** Hands over the JIT config and starts the runner without waiting for it. */
  startRunner(name: string, jitConfig: string): Promise<void>;
  destroy(name: string): Promise<void>;
}

const MARKER = "user.exebox.ci";
const CREATED = "user.exebox.ci.created";
const RUNNER_ID = "user.exebox.ci.runner_id";

/** Must match ci-runner/image/build-image.sh. */
const JIT_PATH = "/home/runner/.jitconfig";
const RUNNER_UID = "1001";
/** Longest wait for a TCP and TLS connection. */
const CONNECT_TIMEOUT_MS = 10_000;
/** For calls that only read, so a stalled worker cannot hold up the others. */
const READ_TIMEOUT_MS = 15_000;
const RUNNER_UNIT = "exebox-ci-runner.service";

type Operation = {
  id?: string;
  status?: string;
  status_code?: number;
  err?: string;
  metadata?: Record<string, unknown> | null;
};

type RawInstance = {
  name: string;
  status: string;
  config?: Record<string, string>;
};

class IncusError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/**
 * Agent that hands out a socket only after the server certificate matches the
 * pinned fingerprint. Incus certificates are self-signed, and Node skips
 * `checkServerIdentity` for those, so the check has to happen here.
 */
class PinnedAgent extends https.Agent {
  constructor(
    private readonly fingerprint: string,
    private readonly connectTimeoutMs: number,
    options: https.AgentOptions,
  ) {
    super({ ...options, rejectUnauthorized: false, maxCachedSessions: 0 });
  }

  override createConnection(
    options: tls.ConnectionOptions,
    callback?: (err: Error | null, stream: Duplex) => void,
  ): Duplex | null | undefined {
    const socket = tls.connect(options);
    const fail = (err: Error) => callback?.(err, socket);
    // The request has no socket yet, so its own timeout is not running.
    const timer = setTimeout(
      () => socket.destroy(new Error("Incus: connect timeout")),
      this.connectTimeoutMs,
    );
    socket.once("close", () => clearTimeout(timer));
    socket.once("error", fail);
    socket.once("secureConnect", () => {
      clearTimeout(timer);
      const raw = socket.getPeerCertificate().raw;
      const actual = raw
        ? new X509Certificate(raw).fingerprint256.replace(/:/g, "").toLowerCase()
        : "";
      if (actual !== this.fingerprint) {
        socket.destroy(new Error("Incus server fingerprint mismatch"));
        return;
      }
      socket.off("error", fail);
      callback?.(null, socket);
    });
    return undefined;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class IncusClient implements SandboxHost {
  private readonly agent: https.Agent;

  constructor(
    private readonly cfg: Pick<Config, "incus" | "readyTimeoutMs">,
    private readonly worker: WorkerConfig,
    connectTimeoutMs = CONNECT_TIMEOUT_MS,
  ) {
    this.agent = new PinnedAgent(worker.fingerprint, connectTimeoutMs, {
      cert: cfg.incus.cert,
      key: cfg.incus.key,
    });
  }

  async list(): Promise<Sandbox[]> {
    const all = await this.call<RawInstance[]>(
      "GET",
      "/1.0/instances?recursion=1",
    );
    // Instances without our marker, such as an image build, are left alone.
    return all
      .filter((i) => i.config?.[MARKER] === "true")
      .map((i) => ({
        name: i.name,
        status: i.status,
        createdAt: Number(i.config?.[CREATED]) || 0,
        runnerId: Number(i.config?.[RUNNER_ID]) || null,
      }));
  }

  async usage(name: string): Promise<Usage> {
    const state = await this.call<{
      cpu?: { usage?: number };
      memory?: { usage?: number };
    }>("GET", `${instance(name)}/state`);
    return {
      cpuNs: state.cpu?.usage ?? 0,
      memoryBytes: state.memory?.usage ?? 0,
    };
  }

  async load(): Promise<HostLoad> {
    const r = await this.call<{
      cpu: { total: number };
      load?: { average1min?: number };
      memory: { total: number; used: number };
    }>("GET", "/1.0/resources");
    return {
      cpus: r.cpu.total,
      load1: r.load?.average1min ?? null,
      memoryTotalBytes: r.memory.total,
      memoryUsedBytes: r.memory.used,
    };
  }

  async create(name: string, createdAt: number): Promise<void> {
    await this.operation("POST", "/1.0/instances", {
      name,
      type: this.worker.isolation,
      // Size, network and isolation all come from the project's profile.
      profiles: ["default"],
      config: { [MARKER]: "true", [CREATED]: String(createdAt) },
      source: { type: "image", alias: this.cfg.incus.image },
    });
    await this.operation("PUT", `${instance(name)}/state`, {
      action: "start",
      timeout: 120,
    });
  }

  async waitReady(name: string): Promise<void> {
    const deadline = Date.now() + this.cfg.readyTimeoutMs;
    while (Date.now() < deadline) {
      const state = await this.call<{ status: string; processes?: number }>(
        "GET",
        `${instance(name)}/state`,
      );
      // The process count is only known once the guest agent answers.
      if (state.status === "Running" && (state.processes ?? 0) > 0) return;
      await sleep(1_000);
    }
    throw new Error(`Incus: ${name} was not ready in time`);
  }

  async setRunnerId(name: string, id: number): Promise<void> {
    await this.call("PATCH", instance(name), {
      config: { [RUNNER_ID]: String(id) },
    });
  }

  async startRunner(name: string, jitConfig: string): Promise<void> {
    await this.raw(
      "POST",
      `${instance(name)}/files?path=${encodeURIComponent(JIT_PATH)}`,
      Buffer.from(jitConfig),
      {
        "Content-Type": "application/octet-stream",
        "X-Incus-type": "file",
        "X-Incus-mode": "0600",
        "X-Incus-uid": RUNNER_UID,
        "X-Incus-gid": RUNNER_UID,
      },
    );
    // A container accepts commands before its systemd does, so try for a while.
    let code: unknown;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const done = await this.operation("POST", `${instance(name)}/exec`, {
        command: ["systemctl", "start", "--no-block", RUNNER_UNIT],
        "wait-for-websocket": false,
        interactive: false,
      });
      code = done.metadata?.return;
      if (code === 0) return;
      await sleep(1_000);
    }
    throw new Error(`Incus: starting the runner in ${name} returned ${code}`);
  }

  async destroy(name: string): Promise<void> {
    try {
      await this.operation("PUT", `${instance(name)}/state`, {
        action: "stop",
        timeout: 30,
        force: true,
      });
    } catch {
      // Already stopped or gone. The delete below decides.
    }
    try {
      await this.operation("DELETE", instance(name));
    } catch (err) {
      if (!(err instanceof IncusError && err.status === 404)) throw err;
    }
  }

  private async operation(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<Operation> {
    let op = await this.call<Operation>(method, path, body);
    if (op.status_code !== 200) {
      if (!op.id) throw new Error(`Incus: ${method} ${path} gave no operation`);
      op = await this.call<Operation>(
        "GET",
        `/1.0/operations/${encodeURIComponent(op.id)}/wait?timeout=280`,
      );
    }
    if (op.status_code !== 200) {
      throw new Error(`Incus: ${method} ${path}: ${op.err || op.status}`);
    }
    return op;
  }

  private async call<T>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    const text = await this.raw(
      method,
      path,
      body === undefined ? undefined : Buffer.from(JSON.stringify(body)),
      { "Content-Type": "application/json" },
    );
    return (JSON.parse(text) as { metadata: T }).metadata;
  }

  private raw(
    method: string,
    path: string,
    payload: Buffer | undefined,
    headers: Record<string, string>,
  ): Promise<string> {
    const url = new URL(this.worker.endpoint + path);
    url.searchParams.set("project", this.cfg.incus.project);
    return new Promise((resolve, reject) => {
      const req = https.request(
        url,
        {
          method,
          agent: this.agent,
          timeout: method === "GET" && !path.includes("/wait?")
            ? READ_TIMEOUT_MS
            : 290_000,
          headers: payload
            ? { ...headers, "Content-Length": payload.length }
            : {},
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("error", reject);
          res.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            const status = res.statusCode ?? 0;
            if (status >= 200 && status < 300) {
              resolve(text);
              return;
            }
            reject(
              new IncusError(
                `Incus: ${method} ${url.pathname}: HTTP ${status} ${text.slice(0, 200)}`,
                status,
              ),
            );
          });
        },
      );
      req.on("timeout", () => req.destroy(new Error("Incus: timeout")));
      req.on("error", reject);
      req.end(payload);
    });
  }
}

function instance(name: string): string {
  return `/1.0/instances/${encodeURIComponent(name)}`;
}
