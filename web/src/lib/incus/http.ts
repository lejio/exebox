import { createHash, X509Certificate } from "node:crypto";
import https from "node:https";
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
    const req = https.request(
      {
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
        rejectUnauthorized: false,
        timeout: timeoutMs,
        checkServerIdentity: (_host, peerCert) => {
          if (!worker.fingerprint) return undefined;
          const raw = (peerCert as { raw?: Buffer }).raw;
          if (!raw) return undefined;
          const fp = fingerprintFromDer(raw);
          if (fp === worker.fingerprint) return undefined;
          return Object.assign(new Error("Incus server fingerprint mismatch"), {
            code: "ERR_TLS_FINGERPRINT_MISMATCH",
          });
        },
      },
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
