import { createHash, X509Certificate } from "node:crypto";
import https from "node:https";
import type { Duplex } from "node:stream";
import tls from "node:tls";
import type { IncusResponse, IncusWorkerConfig } from "./types";

function normalizeFingerprint(fp: string): string {
  return fp.replace(/:/g, "").toLowerCase();
}

function fingerprintFromDer(der: Buffer): string {
  try {
    return normalizeFingerprint(new X509Certificate(der).fingerprint256);
  } catch {
    return createHash("sha256").update(der).digest("hex");
  }
}

type PinnedRequestOptions = https.RequestOptions & {
  /** Agent options win over request options, so `timeout` cannot carry this. */
  handshakeTimeoutMs?: number;
};

/**
 * Agent that hands out a socket only after the server certificate matches the
 * pinned fingerprint, so no request bytes reach any other server. Incus
 * certificates are self-signed, and Node skips `checkServerIdentity` when chain
 * verification has failed, so the check has to happen here.
 */
class PinnedAgent extends https.Agent {
  readonly fingerprint: string;

  constructor(fingerprint: string) {
    // keepAlive and timeout match https.globalAgent.
    super({
      keepAlive: true,
      timeout: 5_000,
      rejectUnauthorized: false,
      maxCachedSessions: 0,
    });
    this.fingerprint = fingerprint;
  }

  override createConnection(
    options: tls.ConnectionOptions & PinnedRequestOptions,
    callback?: (err: Error | null, stream: Duplex) => void,
  ): Duplex | null | undefined {
    const socket = tls.connect({
      ...options,
      timeout: options.handshakeTimeoutMs ?? options.timeout,
    } as tls.ConnectionOptions);
    const fail = (err: Error) => callback?.(err, socket);
    // The request cannot see this socket yet, so it cannot time it out.
    const onTimeout = () => socket.destroy(new Error("timeout"));
    socket.once("error", fail);
    socket.once("timeout", onTimeout);
    socket.once("secureConnect", () => {
      const raw = socket.getPeerCertificate().raw;
      if (!raw || fingerprintFromDer(raw) !== this.fingerprint) {
        socket.destroy(
          Object.assign(new Error("Incus server fingerprint mismatch"), {
            code: "ERR_TLS_FINGERPRINT_MISMATCH",
          }),
        );
        return;
      }
      socket.off("error", fail);
      socket.off("timeout", onTimeout);
      callback?.(null, socket);
    });
    return undefined;
  }
}

/** One agent per fingerprint: a pooled socket was checked against that pin. */
const pinnedAgents = new Map<string, PinnedAgent>();
const warnedUnpinned = new Set<string>();

/** Pinned agent for the worker, or undefined (default agent) without a pin. */
function agentFor(worker: IncusWorkerConfig): https.Agent | undefined {
  if (!worker.fingerprint) {
    if (!warnedUnpinned.has(worker.name)) {
      warnedUnpinned.add(worker.name);
      console.warn(
        `[incus] worker ${worker.name} has no fingerprint configured; its server certificate is not verified`,
      );
    }
    return undefined;
  }
  const fingerprint = normalizeFingerprint(worker.fingerprint);
  let agent = pinnedAgents.get(fingerprint);
  if (!agent) {
    agent = new PinnedAgent(fingerprint);
    pinnedAgents.set(fingerprint, agent);
  }
  return agent;
}

export type IncusRequestResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string };

export type IncusRequestOpts = {
  method?: string;
  body?: unknown;
  /** Socket / overall request timeout in ms. */
  timeoutMs?: number;
};

function incusHttpsRequest(
  worker: IncusWorkerConfig,
  path: string,
  cert: Buffer,
  key: Buffer,
  opts: IncusRequestOpts & { accept?: string } = {},
): Promise<IncusRequestResult<string>> {
  const method = opts.method ?? "GET";
  const timeoutMs = opts.timeoutMs ?? 8_000;
  const base = new URL(worker.endpoint);
  const urlPath = path.startsWith("/") ? path : `/${path}`;
  const payload =
    opts.body === undefined ? undefined : JSON.stringify(opts.body);

  return new Promise((resolve) => {
    const requestOptions: PinnedRequestOptions = {
      protocol: base.protocol,
      hostname: base.hostname,
      port: base.port || 443,
      path: urlPath,
      method,
      headers: {
        Accept: opts.accept ?? "application/json",
        ...(payload
          ? {
              "Content-Type": "application/json",
              "Content-Length": Buffer.byteLength(payload),
            }
          : {}),
      },
      cert,
      key,
      agent: agentFor(worker),
      rejectUnauthorized: false,
      timeout: timeoutMs,
      handshakeTimeoutMs: timeoutMs,
    };
    const req = https.request(
      requestOptions,
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const body = Buffer.concat(chunks).toString("utf8");
          if (!res.statusCode || res.statusCode >= 400) {
            resolve({
              ok: false,
              error: `HTTP ${res.statusCode ?? "?"}${body ? `: ${body.slice(0, 200)}` : ""}`,
            });
            return;
          }
          resolve({ ok: true, data: body });
        });
      },
    );

    req.on("timeout", () => {
      req.destroy(new Error("timeout"));
    });
    req.on("error", (err) => {
      resolve({ ok: false, error: err.message });
    });
    if (payload) req.write(payload);
    req.end();
  });
}

/** Raw Incus HTTPS body (for log files / non-JSON). */
export function requestIncusRaw(
  worker: IncusWorkerConfig,
  path: string,
  cert: Buffer,
  key: Buffer,
  opts: IncusRequestOpts = {},
): Promise<IncusRequestResult<string>> {
  return incusHttpsRequest(worker, path, cert, key, {
    ...opts,
    accept: "*/*",
  });
}

/** Low-level Incus HTTPS call (mTLS). Returns metadata on sync/async success. */
export function requestIncus<T>(
  worker: IncusWorkerConfig,
  path: string,
  cert: Buffer,
  key: Buffer,
  opts: IncusRequestOpts = {},
): Promise<IncusRequestResult<T>> {
  return incusHttpsRequest(worker, path, cert, key, opts).then((res) => {
    if (!res.ok) return res;
    try {
      const json = JSON.parse(res.data) as IncusResponse<T>;
      if (json.type === "error") {
        return { ok: false as const, error: json.status || "Incus error" };
      }
      return { ok: true as const, data: json.metadata };
    } catch (err) {
      return {
        ok: false as const,
        error: err instanceof Error ? err.message : "invalid JSON",
      };
    }
  });
}
