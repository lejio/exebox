import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { unlinkSync, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { chmodSync } from "node:fs";
import type { ProvisionerConfig } from "./config.js";
import type { ExeboxDb } from "./db.js";
import {
  loadGroupsFromDb,
  saveGroupsToDb,
} from "./db/groups.js";
import {
  clearGroupIdFromWorkers,
  loadWorkerSettingsFromDb,
  saveWorkerSettingsToDb,
} from "./db/worker-settings.js";
import { insertSamples, queryHistory } from "./db/metrics.js";
import { appendEvent, listEvents } from "./db/events.js";
import {
  deleteEnvironment,
  listEnvironments,
  reconcileEnvironments,
  upsertEnvironment,
} from "./db/environments.js";
import {
  createJobRecord,
  loadJob,
  listJobs,
  runJob,
  saveJob,
} from "./jobs.js";
import { buildRegistry, listProviders } from "./providers/registry.js";
import type { SharedJobFields } from "./providers/types.js";
import {
  loadFleet,
  removeHost,
  saveFleet,
  writeFleetInventory,
} from "./fleet.js";
import { removeWorkerEntry } from "./workers-merge.js";
import {
  applyWorkerSettingsPatch,
  clearWorkerSettings,
  listKnownWorkerNames,
  type WorkerSettingsPatch,
} from "./worker-settings.js";
import {
  createComputeGroup,
  deleteComputeGroup,
  updateComputeGroup,
} from "./groups.js";
import {
  applyMailConfigPatch,
  loadMailConfig,
  redactMailConfig,
  saveMailConfig,
  type MailConfigPatch,
  type MailProviderId,
} from "./mail.js";

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function json(res: ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(data),
  });
  res.end(data);
}

function parseShared(raw: unknown): SharedJobFields {
  if (!raw || typeof raw !== "object") throw new Error("shared is required");
  const s = raw as Record<string, unknown>;
  const name = String(s.name ?? "").trim();
  if (!name || !/^[a-z0-9][a-z0-9-]*$/.test(name)) {
    throw new Error("shared.name must be lowercase alphanumeric with hyphens");
  }
  const role = String(s.role ?? "worker");
  if (!["hub", "worker", "utility"].includes(role)) {
    throw new Error("shared.role must be hub|worker|utility");
  }
  const arch = String(s.arch ?? "amd64");
  if (!["amd64", "arm64"].includes(arch)) {
    throw new Error("shared.arch must be amd64|arm64");
  }
  return {
    name,
    role: role as SharedJobFields["role"],
    arch: arch as SharedJobFields["arch"],
    machineClass:
      s.machineClass === "dedicated" ||
      s.machineClass === "bare_metal" ||
      s.machineClass === "vps"
        ? s.machineClass
        : undefined,
    sshUser: typeof s.sshUser === "string" ? s.sshUser : undefined,
  };
}

export function startServer(cfg: ProvisionerConfig, db: ExeboxDb): void {
  const adapters = buildRegistry(cfg);

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", "http://provisioner.local");
      const path = url.pathname;
      const method = req.method || "GET";

      if (method === "GET" && path === "/health") {
        json(res, 200, { ok: true });
        return;
      }

      if (method === "GET" && path === "/providers") {
        json(res, 200, { providers: listProviders(adapters) });
        return;
      }

      if (method === "GET" && path === "/jobs") {
        json(res, 200, { jobs: listJobs(cfg.jobsDir) });
        return;
      }

      const jobMatch = path.match(/^\/jobs\/([^/]+)$/);
      if (method === "GET" && jobMatch) {
        const job = loadJob(cfg.jobsDir, jobMatch[1]);
        if (!job) {
          json(res, 404, { error: "job not found" });
          return;
        }
        json(res, 200, { job });
        return;
      }

      if (method === "POST" && path === "/jobs") {
        const raw = await readBody(req);
        let body: Record<string, unknown>;
        try {
          body = JSON.parse(raw || "{}") as Record<string, unknown>;
        } catch {
          json(res, 400, { error: "invalid JSON" });
          return;
        }
        const provider = String(body.provider ?? "").trim();
        if (!provider) {
          json(res, 400, { error: "provider is required" });
          return;
        }
        let shared: SharedJobFields;
        try {
          shared = parseShared(body.shared);
        } catch (e) {
          json(res, 400, {
            error: e instanceof Error ? e.message : String(e),
          });
          return;
        }
        const params =
          body.params && typeof body.params === "object"
            ? (body.params as Record<string, unknown>)
            : {};

        try {
          getAdapterOrThrow(adapters, provider);
        } catch (e) {
          json(res, 400, {
            error: e instanceof Error ? e.message : String(e),
          });
          return;
        }

        const job = createJobRecord(provider, shared, params);
        saveJob(cfg.jobsDir, job);
        appendEvent(db, "job.create", job.id, {
          provider,
          name: shared.name,
        });
        // Fire and forget — client polls
        void runJob(cfg, adapters, job);
        json(res, 202, { job });
        return;
      }

      if (method === "GET" && path === "/workers/settings") {
        const settings = loadWorkerSettingsFromDb(db);
        json(res, 200, { settings: settings.workers });
        return;
      }

      if (method === "GET" && path === "/groups") {
        const file = loadGroupsFromDb(db);
        json(res, 200, { groups: file.groups });
        return;
      }

      if (method === "POST" && path === "/groups") {
        const raw = await readBody(req);
        let body: Record<string, unknown>;
        try {
          body = JSON.parse(raw || "{}") as Record<string, unknown>;
        } catch {
          json(res, 400, { error: "invalid JSON" });
          return;
        }
        try {
          const current = loadGroupsFromDb(db);
          const { file, group } = createComputeGroup(current, {
            name: String(body.name ?? ""),
            notes: typeof body.notes === "string" ? body.notes : undefined,
          });
          saveGroupsToDb(db, file);
          appendEvent(db, "group.create", group.id, { name: group.name });
          json(res, 201, { group });
        } catch (e) {
          json(res, 400, {
            error: e instanceof Error ? e.message : String(e),
          });
        }
        return;
      }

      const groupMatch = path.match(/^\/groups\/([^/]+)$/);
      if (method === "PATCH" && groupMatch) {
        const id = decodeURIComponent(groupMatch[1]);
        const raw = await readBody(req);
        let body: Record<string, unknown>;
        try {
          body = JSON.parse(raw || "{}") as Record<string, unknown>;
        } catch {
          json(res, 400, { error: "invalid JSON" });
          return;
        }
        try {
          const current = loadGroupsFromDb(db);
          const patch: { name?: string; notes?: string | null } = {};
          if ("name" in body) patch.name = String(body.name ?? "");
          if ("notes" in body) {
            patch.notes =
              body.notes === null
                ? null
                : typeof body.notes === "string"
                  ? body.notes
                  : null;
          }
          const { file, group } = updateComputeGroup(current, id, patch);
          saveGroupsToDb(db, file);
          appendEvent(db, "group.patch", id, patch as Record<string, unknown>);
          json(res, 200, { group });
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e);
          const status = /not found/i.test(message) ? 404 : 400;
          json(res, status, { error: message });
        }
        return;
      }

      if (method === "DELETE" && groupMatch) {
        const id = decodeURIComponent(groupMatch[1]);
        try {
          const current = loadGroupsFromDb(db);
          const next = deleteComputeGroup(current, id);
          saveGroupsToDb(db, next);
          clearGroupIdFromWorkers(db, id);
          appendEvent(db, "group.delete", id);
          json(res, 200, { id, deleted: true });
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e);
          const status = /not found/i.test(message) ? 404 : 400;
          json(res, status, { error: message });
        }
        return;
      }

      if (method === "GET" && path === "/environments") {
        json(res, 200, { environments: listEnvironments(db) });
        return;
      }

      if (method === "POST" && path === "/environments/reconcile") {
        const raw = await readBody(req);
        let body: Record<string, unknown>;
        try {
          body = JSON.parse(raw || "{}") as Record<string, unknown>;
        } catch {
          json(res, 400, { error: "invalid JSON" });
          return;
        }
        const list = Array.isArray(body.environments) ? body.environments : [];
        const desired = list
          .filter((e) => e && typeof e === "object")
          .map((e) => {
            const row = e as Record<string, unknown>;
            const name = String(row.name ?? "");
            const instanceId = String(
              row.instanceId ?? row.instance_id ?? name,
            );
            return {
              name,
              instanceId,
              worker: String(row.worker ?? ""),
              instanceType:
                typeof row.instanceType === "string"
                  ? row.instanceType
                  : typeof row.instance_type === "string"
                    ? row.instance_type
                    : undefined,
            };
          });
        const scopeRaw = Array.isArray(body.scopeWorkers)
          ? body.scopeWorkers
          : [];
        const scopeWorkers = scopeRaw
          .map((w) => String(w ?? "").trim())
          .filter(Boolean);
        try {
          const result = reconcileEnvironments(db, {
            desired,
            scopeWorkers: scopeWorkers.length > 0 ? scopeWorkers : undefined,
          });
          if (result.upserted > 0 || result.deleted > 0) {
            appendEvent(db, "environment.reconcile", null, {
              upserted: result.upserted,
              deleted: result.deleted,
              total: result.environments.length,
            });
          }
          json(res, 200, result);
        } catch (e) {
          json(res, 400, {
            error: e instanceof Error ? e.message : String(e),
          });
        }
        return;
      }

      const envMatch = path.match(/^\/environments\/([^/]+)$/);
      if (method === "PUT" && envMatch) {
        const name = decodeURIComponent(envMatch[1]);
        const raw = await readBody(req);
        let body: Record<string, unknown>;
        try {
          body = JSON.parse(raw || "{}") as Record<string, unknown>;
        } catch {
          json(res, 400, { error: "invalid JSON" });
          return;
        }
        try {
          const instanceId = String(
            body.instanceId ?? body.instance_id ?? name,
          );
          const env = upsertEnvironment(db, {
            name,
            instanceId,
            worker: String(body.worker ?? ""),
            instanceType:
              typeof body.instanceType === "string"
                ? body.instanceType
                : typeof body.instance_type === "string"
                  ? body.instance_type
                  : undefined,
          });
          appendEvent(db, "environment.upsert", env.name, {
            worker: env.worker,
            instanceId: env.instanceId,
            instanceType: env.instanceType,
          });
          json(res, 200, { environment: env });
        } catch (e) {
          json(res, 400, {
            error: e instanceof Error ? e.message : String(e),
          });
        }
        return;
      }

      if (method === "DELETE" && envMatch) {
        const name = decodeURIComponent(envMatch[1]);
        try {
          const deleted = deleteEnvironment(db, name);
          if (!deleted) {
            json(res, 404, { error: `environment '${name}' not found` });
            return;
          }
          appendEvent(db, "environment.delete", name);
          json(res, 200, { name, deleted: true });
        } catch (e) {
          json(res, 400, {
            error: e instanceof Error ? e.message : String(e),
          });
        }
        return;
      }

      if (method === "POST" && path === "/metrics/samples") {
        const raw = await readBody(req);
        let body: Record<string, unknown>;
        try {
          body = JSON.parse(raw || "{}") as Record<string, unknown>;
        } catch {
          json(res, 400, { error: "invalid JSON" });
          return;
        }
        const ts =
          typeof body.ts === "number" && Number.isFinite(body.ts)
            ? body.ts
            : Date.now();
        const samplesRaw = Array.isArray(body.samples) ? body.samples : [];
        const samples = samplesRaw
          .filter((s) => s && typeof s === "object")
          .map((s) => {
            const row = s as Record<string, unknown>;
            return {
              worker: String(row.worker ?? ""),
              cpuRatio:
                typeof row.cpuRatio === "number" ? row.cpuRatio : null,
              ramRatio:
                typeof row.ramRatio === "number" ? row.ramRatio : null,
              diskRatio:
                typeof row.diskRatio === "number" ? row.diskRatio : null,
              envCount:
                typeof row.envCount === "number" ? row.envCount : null,
            };
          });
        const inserted = insertSamples(db, ts, samples);
        json(res, 202, { inserted });
        return;
      }

      if (method === "GET" && path === "/metrics/history") {
        const worker = url.searchParams.get("worker") ?? undefined;
        const fromRaw = url.searchParams.get("from");
        const toRaw = url.searchParams.get("to");
        const limitRaw = url.searchParams.get("limit");
        const from = fromRaw ? Number(fromRaw) : undefined;
        const to = toRaw ? Number(toRaw) : undefined;
        const limit = limitRaw ? Number(limitRaw) : undefined;
        const samples = queryHistory(db, {
          worker,
          from:
            from !== undefined && Number.isFinite(from) ? from : undefined,
          to: to !== undefined && Number.isFinite(to) ? to : undefined,
          limit:
            limit !== undefined && Number.isFinite(limit) ? limit : undefined,
        });
        json(res, 200, { samples });
        return;
      }

      if (method === "GET" && path === "/events") {
        const limitRaw = url.searchParams.get("limit");
        const limit = limitRaw ? Number(limitRaw) : undefined;
        const events = listEvents(db, {
          limit:
            limit !== undefined && Number.isFinite(limit) ? limit : undefined,
        });
        json(res, 200, { events });
        return;
      }

      if (method === "GET" && path === "/mail") {
        const config = loadMailConfig(cfg.mailConfigPath);
        json(res, 200, {
          mail: redactMailConfig(config),
          // Internal: full config for BFF send (same socket trust boundary)
          _secret: config,
        });
        return;
      }

      if (method === "PUT" && path === "/mail") {
        const raw = await readBody(req);
        let body: Record<string, unknown>;
        try {
          body = JSON.parse(raw || "{}") as Record<string, unknown>;
        } catch {
          json(res, 400, { error: "invalid JSON" });
          return;
        }
        try {
          const current = loadMailConfig(cfg.mailConfigPath);
          const patch = parseMailConfigPatch(body, current);
          const next = applyMailConfigPatch(current, patch);
          saveMailConfig(cfg.mailConfigPath, next);
          appendEvent(db, "mail.put", next.provider);
          json(res, 200, { mail: redactMailConfig(next) });
        } catch (e) {
          json(res, 400, {
            error: e instanceof Error ? e.message : String(e),
          });
        }
        return;
      }

      const workerMatch = path.match(/^\/workers\/([^/]+)$/);
      if (method === "PATCH" && workerMatch) {
        const name = decodeURIComponent(workerMatch[1]);
        const known = listKnownWorkerNames(cfg.workersJsonPath);
        if (!known.includes(name)) {
          json(res, 404, { error: `worker ${name} not found` });
          return;
        }
        const raw = await readBody(req);
        let body: Record<string, unknown>;
        try {
          body = JSON.parse(raw || "{}") as Record<string, unknown>;
        } catch {
          json(res, 400, { error: "invalid JSON" });
          return;
        }
        let patch: WorkerSettingsPatch;
        try {
          patch = parseWorkerSettingsPatch(body);
        } catch (e) {
          json(res, 400, {
            error: e instanceof Error ? e.message : String(e),
          });
          return;
        }
        if (Object.keys(patch).length === 0) {
          json(res, 400, { error: "no editable fields provided" });
          return;
        }
        const current = loadWorkerSettingsFromDb(db);
        const updated = applyWorkerSettingsPatch(current, name, patch);
        saveWorkerSettingsToDb(db, updated);
        appendEvent(db, "worker.patch", name, patch as Record<string, unknown>);
        json(res, 200, {
          name,
          settings: updated.workers[name] ?? {},
        });
        return;
      }

      if (method === "DELETE" && workerMatch) {
        const name = decodeURIComponent(workerMatch[1]);
        const known = listKnownWorkerNames(cfg.workersJsonPath);
        if (!known.includes(name)) {
          json(res, 404, { error: `worker ${name} not found` });
          return;
        }
        const raw = await readBody(req);
        let body: Record<string, unknown>;
        try {
          body = JSON.parse(raw || "{}") as Record<string, unknown>;
        } catch {
          json(res, 400, { error: "invalid JSON" });
          return;
        }
        const confirmName = String(body.confirmName ?? "").trim();
        if (!confirmName) {
          json(res, 400, { error: "confirmName is required" });
          return;
        }
        if (confirmName !== name) {
          json(res, 400, {
            error: "confirmName must match the inventory hostname exactly",
          });
          return;
        }

        const fleet = loadFleet(cfg.fleetPath);
        const fleetRemoval = removeHost(fleet, name);
        let freedProxyPort: number | undefined;
        if (fleetRemoval) {
          saveFleet(cfg.fleetPath, fleetRemoval.fleet);
          writeFleetInventory(cfg.fleetInventoryPath, fleetRemoval.fleet);
          freedProxyPort = fleetRemoval.removed.proxy_port;
        }

        const dropped = removeWorkerEntry(cfg.workersJsonPath, name);
        if (!dropped && !fleetRemoval) {
          json(res, 404, { error: `worker ${name} not found` });
          return;
        }
        const settings = clearWorkerSettings(
          loadWorkerSettingsFromDb(db),
          name,
        );
        saveWorkerSettingsToDb(db, settings);
        appendEvent(db, "worker.remove", name, {
          fleet: Boolean(fleetRemoval),
          freedProxyPort,
        });

        json(res, 200, {
          name,
          removed: true,
          fleet: Boolean(fleetRemoval),
          freedProxyPort,
        });
        return;
      }

      json(res, 404, { error: "not found" });
    } catch (e) {
      json(res, 500, {
        error: e instanceof Error ? e.message : String(e),
      });
    }
  });

  mkdirSync(dirname(cfg.socketPath), { recursive: true });
  if (existsSync(cfg.socketPath)) {
    unlinkSync(cfg.socketPath);
  }

  server.listen(cfg.socketPath, () => {
    chmodSync(cfg.socketPath, 0o666);
    console.log(`exebox-provisioner listening on ${cfg.socketPath}`);
    console.log(`exebox-provisioner db ${cfg.dbPath}`);
  });
}

function getAdapterOrThrow(
  adapters: ReturnType<typeof buildRegistry>,
  id: string,
) {
  const a = adapters.find((x) => x.id === id);
  if (!a) throw new Error(`Unknown provider: ${id}`);
  return a;
}

function parseWorkerSettingsPatch(
  body: Record<string, unknown>,
): WorkerSettingsPatch {
  const patch: WorkerSettingsPatch = {};
  if ("label" in body) {
    if (body.label === null) patch.label = null;
    else if (typeof body.label === "string") {
      const label = body.label.trim();
      if (label.length > 64) {
        throw new Error("label must be at most 64 characters");
      }
      patch.label = label;
    } else {
      throw new Error("label must be a string or null");
    }
  }
  if ("notes" in body) {
    if (body.notes === null) patch.notes = null;
    else if (typeof body.notes === "string") {
      const notes = body.notes.trim();
      if (notes.length > 500) {
        throw new Error("notes must be at most 500 characters");
      }
      patch.notes = notes;
    } else {
      throw new Error("notes must be a string or null");
    }
  }
  if ("enabled" in body) {
    if (typeof body.enabled !== "boolean") {
      throw new Error("enabled must be a boolean");
    }
    patch.enabled = body.enabled;
  }
  if ("groupId" in body) {
    if (body.groupId === null) patch.groupId = null;
    else if (typeof body.groupId === "string") {
      patch.groupId = body.groupId.trim() || null;
    } else {
      throw new Error("groupId must be a string or null");
    }
  }
  return patch;
}

function parseMailConfigPatch(
  body: Record<string, unknown>,
  current: ReturnType<typeof loadMailConfig>,
): MailConfigPatch {
  const patch: MailConfigPatch = {};
  if ("provider" in body) {
    const p = String(body.provider ?? "none").trim().toLowerCase();
    if (p !== "none" && p !== "resend") {
      throw new Error("provider must be none or resend");
    }
    patch.provider = p as MailProviderId;
  }
  if ("apiKey" in body) {
    if (body.apiKey === null) patch.apiKey = null;
    else if (typeof body.apiKey === "string") {
      const key = body.apiKey.trim();
      // Empty string means "keep existing" when updating other fields
      if (key) patch.apiKey = key;
    } else {
      throw new Error("apiKey must be a string or null");
    }
  } else if (
    (patch.provider ?? current.provider) === "resend" &&
    !current.apiKey
  ) {
    // require explicit key when enabling resend without existing key
  }
  if ("from" in body) {
    if (body.from === null) patch.from = null;
    else if (typeof body.from === "string") patch.from = body.from;
    else throw new Error("from must be a string or null");
  }
  if ("replyTo" in body) {
    if (body.replyTo === null) patch.replyTo = null;
    else if (typeof body.replyTo === "string") patch.replyTo = body.replyTo;
    else throw new Error("replyTo must be a string or null");
  }
  return patch;
}
