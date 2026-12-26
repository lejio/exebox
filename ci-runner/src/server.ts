import { createHash, timingSafeEqual } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { verifySignature } from "./signature.js";

const MAX_BODY_BYTES = 1024 * 1024;
const MAX_CONTROL_BODY_BYTES = 1024;

export type WebhookConfig = {
  webhookSecret: string;
  repo: string;
  /** Whether some worker could run a job with these labels. */
  accepts: (labels: string[]) => boolean;
};

/** Read-only job and worker data, behind its own token. */
export type TelemetryApi = {
  tokenHash: string;
  overview: () => unknown;
  list: (limit: number) => unknown;
  one: (id: number) => unknown | null;
};

/** Changes which machines CI uses, behind its own token. */
export type ControlApi = {
  tokenHash: string;
  hasWorker: (name: string) => boolean;
  setEnabled: (name: string, enabled: boolean) => void;
  setPreferred: (name: string | null) => void;
  overview: () => unknown;
};

/** Read the body; null when it is larger than the limit. */
async function readBody(
  req: IncomingMessage,
  limit = MAX_BODY_BYTES,
): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function reply(res: ServerResponse, status: number, text: string): void {
  res.writeHead(status, { "Content-Type": "text/plain" });
  res.end(`${text}\n`);
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(body));
}

/** Run id when the event is about one of our jobs, else null. */
export function runToCheck(payload: unknown, cfg: WebhookConfig): number | null {
  const p = payload as {
    repository?: { full_name?: unknown };
    workflow_job?: { run_id?: unknown; labels?: unknown };
  } | null;
  const repo = p?.repository?.full_name;
  const runId = p?.workflow_job?.run_id;
  const labels = p?.workflow_job?.labels;
  if (typeof repo !== "string" || typeof runId !== "number") return null;
  if (repo.toLowerCase() !== cfg.repo.toLowerCase()) return null;
  if (!Array.isArray(labels) || !labels.every((l) => typeof l === "string")) {
    return null;
  }
  return cfg.accepts(labels) ? runId : null;
}

function tokenMatches(header: string | undefined, hash: string): boolean {
  const token = /^Bearer (\S+)$/.exec(header ?? "")?.[1];
  if (!token) return false;
  const actual = createHash("sha256").update(token).digest();
  return timingSafeEqual(actual, Buffer.from(hash, "hex"));
}

function handleTelemetry(
  req: IncomingMessage,
  res: ServerResponse,
  api: TelemetryApi,
): void {
  const send = (status: number, body: unknown) => sendJson(res, status, body);
  if (!tokenMatches(req.headers.authorization, api.tokenHash)) {
    return send(401, { error: "unauthorized" });
  }
  if (req.method !== "GET") return send(405, { error: "read only" });
  const url = new URL(req.url!, "http://localhost");
  if (url.pathname === "/telemetry/v1/overview") return send(200, api.overview());
  if (url.pathname === "/telemetry/v1/jobs") {
    const limit = Number(url.searchParams.get("limit") ?? 50);
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      return send(400, { error: "limit must be 1 to 200" });
    }
    return send(200, api.list(limit));
  }
  const id = /^\/telemetry\/v1\/jobs\/(\d+)$/.exec(url.pathname)?.[1];
  const job = id ? api.one(Number(id)) : null;
  return job ? send(200, job) : send(404, { error: "not found" });
}

/** The value of `key` when it is the only field of a JSON object. */
function onlyField(body: Buffer, key: string): unknown {
  try {
    const parsed: unknown = JSON.parse(body.toString("utf8"));
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const entries = Object.entries(parsed);
    return entries.length === 1 && entries[0]![0] === key
      ? entries[0]![1]
      : undefined;
  } catch {
    return undefined;
  }
}

async function handleControl(
  req: IncomingMessage,
  res: ServerResponse,
  api: ControlApi,
): Promise<void> {
  const fail = (status: number, error: string) => {
    // The body may be unread, so the connection cannot be used again.
    res.setHeader("Connection", "close");
    sendJson(res, status, { error });
  };
  if (!tokenMatches(req.headers.authorization, api.tokenHash)) {
    return fail(401, "unauthorized");
  }
  const { pathname } = new URL(req.url!, "http://localhost");
  const worker = /^\/control\/v1\/workers\/([a-z0-9-]+)$/.exec(pathname)?.[1];
  if (!worker && pathname !== "/control/v1/preferred") {
    return fail(404, "not found");
  }
  if (req.method !== "PUT") return fail(405, "use PUT");
  if (worker && !api.hasWorker(worker)) return fail(404, "unknown worker");

  const body = await readBody(req, MAX_CONTROL_BODY_BYTES);
  if (!body) return fail(400, "body is too large");
  let change: () => void;
  if (worker) {
    const enabled = onlyField(body, "enabled");
    if (typeof enabled !== "boolean") {
      return fail(400, 'body must be {"enabled": true|false}');
    }
    change = () => api.setEnabled(worker, enabled);
  } else {
    const name = onlyField(body, "worker");
    if (name !== null && typeof name !== "string") {
      return fail(400, 'body must be {"worker": "<name>"|null}');
    }
    if (name !== null && !api.hasWorker(name)) {
      return fail(404, "unknown worker");
    }
    change = () => api.setPreferred(name);
  }
  try {
    change();
  } catch (err) {
    console.log(`switches: could not save: ${(err as Error).message}`);
    return fail(500, "could not save the change");
  }
  sendJson(res, 200, api.overview());
}

/** The webhook only says when to look. What to do is read from GitHub's API. */
export function createWebhookServer(
  cfg: WebhookConfig,
  onRun: (runId: number) => void,
  telemetry: TelemetryApi | null = null,
  control: ControlApi | null = null,
): Server {
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    if (req.method === "GET" && req.url === "/health") {
      return reply(res, 200, "ok");
    }
    if (telemetry && req.url?.startsWith("/telemetry/")) {
      return handleTelemetry(req, res, telemetry);
    }
    if (control && req.url?.startsWith("/control/")) {
      return handleControl(req, res, control);
    }
    if (req.method !== "POST" || req.url !== "/webhook") {
      return reply(res, 404, "not found");
    }
    const body = await readBody(req);
    if (!body) {
      res.setHeader("Connection", "close");
      return reply(res, 413, "too large");
    }
    const signature = req.headers["x-hub-signature-256"];
    if (
      typeof signature !== "string" ||
      !verifySignature(cfg.webhookSecret, body, signature)
    ) {
      return reply(res, 401, "bad signature");
    }
    if (req.headers["x-github-event"] !== "workflow_job") {
      return reply(res, 202, "ignored");
    }
    let payload: unknown;
    try {
      payload = JSON.parse(body.toString("utf8"));
    } catch {
      return reply(res, 400, "bad JSON");
    }
    const runId = runToCheck(payload, cfg);
    if (runId === null) return reply(res, 202, "ignored");
    onRun(runId);
    return reply(res, 202, "accepted");
  };

  const server = createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) reply(res, 500, "error");
      else res.destroy();
    });
  });
  server.requestTimeout = 10_000;
  server.headersTimeout = 5_000;
  return server;
}
