#!/usr/bin/env node
/**
 * Minimal Incus HTTPS API mock for the Exebox dashboard BFF.
 * Implements dashboard GETs plus stop/delete for environment purge (mTLS),
 * and create/start/files/exec for VMs made at runtime (see ci-runner/).
 */
import fs from "node:fs";
import https from "node:https";
import { URL } from "node:url";

const PORT = Number(process.env.PORT || 8443);
const WORKER_NAME = process.env.WORKER_NAME || "exebox-mock";
const PROVIDER = process.env.PROVIDER || "custom";
const ARCH = process.env.ARCH || "amd64";
const CPU_TOTAL = Number(process.env.CPU_TOTAL || 4);
const MEM_TOTAL = Number(process.env.MEM_TOTAL || 8 * 1024 ** 3);
const DISK_TOTAL = Number(process.env.DISK_TOTAL || 100 * 1024 ** 3);
const INSTANCE_COUNT = Math.max(0, Number(process.env.INSTANCE_COUNT || 2));
const CERT_FILE = process.env.TLS_CERT || "/certs/server.crt";
const KEY_FILE = process.env.TLS_KEY || "/certs/server.key";
const CA_FILE = process.env.TLS_CA || "/certs/ca.crt";

function requiredFile(path, label) {
  if (!fs.existsSync(path)) {
    console.error(`mock-incus: missing ${label}: ${path}`);
    process.exit(1);
  }
  return fs.readFileSync(path);
}

const tlsCert = requiredFile(CERT_FILE, "TLS_CERT");
const tlsKey = requiredFile(KEY_FILE, "TLS_KEY");
const tlsCa = requiredFile(CA_FILE, "TLS_CA");

/** Seed instance names once at boot; mutable so purge can remove them. */
const SEED_NAMES = (() => {
  const prefixes = {
    contabo: ["devbox", "ci-runner", "playground"],
    oci: ["arm-build", "edge-test", "scratch"],
    custom: ["sandbox", "lab", "demo"],
  };
  const key = PROVIDER.startsWith("oci")
    ? "oci"
    : PROVIDER === "contabo"
      ? "contabo"
      : "custom";
  const pool = prefixes[key];
  const out = [];
  for (let i = 0; i < INSTANCE_COUNT; i += 1) {
    const base = pool[i % pool.length];
    const suffix = i < pool.length ? "" : `-${i}`;
    out.push(`${base}${suffix}`);
  }
  return out;
})();

/** Live instance set (starts as seed; DELETE removes). */
const LIVE_NAMES = new Set(SEED_NAMES);

/** Stable "started at" per seed instance (staggered ages for uptime display). */
const BOOT_MS = Date.now();
const STARTED_AT = Object.fromEntries(
  SEED_NAMES.map((name, i) => [
    name,
    new Date(BOOT_MS - (i + 1) * 3_600_000 - i * 7 * 60_000).toISOString(),
  ]),
);
const SEED_INDEX = Object.fromEntries(SEED_NAMES.map((name, i) => [name, i]));

/**
 * Instances created over the API, keyed `<project>/<name>`. Unlike the seeds
 * they have real state: created Stopped, and no guest agent until booted.
 */
const CREATED = new Map();
const BOOT_DELAY_MS = Number(process.env.MOCK_BOOT_MS || 500);
/** Projects besides `default`, with their `limits.instances`. */
const PROJECT_LIMITS = JSON.parse(
  process.env.MOCK_PROJECT_LIMITS || '{"exebox-ci":2}',
);
/** Adds GET /__mock/instances and POST /__mock/poweroff/<name> for tests. */
const DEBUG = process.env.MOCK_DEBUG === "1";

function createdIn(project) {
  return [...CREATED.values()].filter((i) => i.project === project);
}

function agentUp(inst) {
  if (inst.status !== "Running") return false;
  // A container takes commands at once; a VM only when its agent is up.
  return inst.type === "container" || booted(inst);
}

function booted(inst) {
  return Date.now() - inst.startedAt >= BOOT_DELAY_MS;
}

function createdView(inst) {
  return {
    name: inst.name,
    type: inst.type,
    status: inst.status,
    status_code: inst.status === "Running" ? 103 : 102,
    architecture: ARCH,
    profiles: inst.profiles,
    config: inst.config,
    expanded_config: inst.config,
    expanded_devices: {},
  };
}

function finishedOperation(id, extra = {}) {
  return asyncEnvelope({ id, status: "Success", status_code: 200, ...extra });
}

/** Create, and every call on a created instance. True when handled. */
async function handleCreated(req, res, method, url, path) {
  const project = url.searchParams.get("project") || "default";
  if (project !== "default" && !(project in PROJECT_LIMITS)) {
    sendJson(res, 404, errorEnvelope("Project not found", 404));
    return true;
  }

  if (DEBUG && path === "/__mock/instances") {
    sendJson(res, 200, envelope([...CREATED.values()]));
    return true;
  }
  const poweroff = path.match(/^\/__mock\/poweroff\/([^/]+)$/);
  if (DEBUG && method === "POST" && poweroff) {
    const inst = CREATED.get(`${project}/${poweroff[1]}`);
    if (inst) inst.status = "Stopped";
    sendJson(res, inst ? 200 : 404, envelope(null));
    return true;
  }

  if (method === "POST" && path === "/1.0/instances") {
    const body = JSON.parse(await readBody(req));
    const limit = PROJECT_LIMITS[project];
    if (limit !== undefined && createdIn(project).length >= limit) {
      sendJson(
        res,
        403,
        errorEnvelope("Reached maximum number of instances in project", 403),
      );
      return true;
    }
    const key = `${project}/${body.name}`;
    if (CREATED.has(key)) {
      sendJson(res, 409, errorEnvelope("Instance already exists", 409));
      return true;
    }
    CREATED.set(key, {
      project,
      name: body.name,
      type: body.type || "container",
      status: "Stopped",
      startedAt: 0,
      profiles: body.profiles || ["default"],
      config: { ...body.config },
      source: body.source,
      files: {},
      execs: [],
    });
    sendJson(res, 202, finishedOperation(`op-create-${body.name}`));
    return true;
  }

  // Only `default` has seeds; other projects list created instances alone.
  if (method === "GET" && path === "/1.0/instances" && project !== "default") {
    sendJson(res, 200, envelope(createdIn(project).map(createdView)));
    return true;
  }

  const match = path.match(/^\/1\.0\/instances\/([^/]+)(?:\/(state|files|exec))?$/);
  if (!match) return false;
  const name = decodeURIComponent(match[1]);
  const inst = CREATED.get(`${project}/${name}`);
  if (!inst) {
    if (project === "default") return false;
    sendJson(res, 404, errorEnvelope("Instance not found", 404));
    return true;
  }
  const action = match[2];

  if (!action && method === "GET") {
    sendJson(res, 200, envelope(createdView(inst)));
  } else if (!action && method === "PATCH") {
    const body = JSON.parse(await readBody(req));
    Object.assign(inst.config, body.config);
    sendJson(res, 200, envelope(null));
  } else if (!action && method === "DELETE") {
    if (inst.status === "Running") {
      sendJson(res, 400, errorEnvelope("Instance is running", 400));
      return true;
    }
    CREATED.delete(`${project}/${name}`);
    sendJson(res, 202, finishedOperation(`op-delete-${name}`));
  } else if (action === "state" && method === "GET") {
    sendJson(
      res,
      200,
      envelope({
        status: inst.status,
        processes: agentUp(inst) ? 20 : -1,
        // As if the guest kept half a core busy.
        cpu: { usage: inst.startedAt ? (Date.now() - inst.startedAt) * 5e5 : 0 },
        memory: { usage: 300 * 1024 ** 2 },
      }),
    );
  } else if (action === "state" && method === "PUT") {
    const body = JSON.parse(await readBody(req));
    if (body.action === "start") {
      inst.status = "Running";
      inst.startedAt = Date.now();
    } else if (inst.status === "Stopped") {
      sendJson(res, 400, errorEnvelope("The instance is already stopped", 400));
      return true;
    } else {
      inst.status = "Stopped";
    }
    sendJson(res, 202, finishedOperation(`op-${body.action}-${name}`));
  } else if (!agentUp(inst)) {
    sendJson(res, 400, errorEnvelope("VM agent isn't currently running", 400));
  } else if (action === "files" && method === "POST") {
    inst.files[url.searchParams.get("path")] = {
      content: await readBody(req),
      mode: req.headers["x-incus-mode"],
      uid: req.headers["x-incus-uid"],
    };
    sendJson(res, 200, envelope(null));
  } else if (action === "exec" && method === "POST") {
    const body = JSON.parse(await readBody(req));
    // systemctl fails until systemd is up.
    if (booted(inst)) inst.execs.push(body.command);
    const code = booted(inst) ? 0 : 1;
    sendJson(res, 202, finishedOperation(`op-exec-${name}`, { metadata: { return: code } }));
  } else {
    sendJson(res, 404, errorEnvelope(`Not found: ${path}`, 404));
  }
  return true;
}

function envelope(metadata, status = "Success", statusCode = 200) {
  return {
    type: "sync",
    status,
    status_code: statusCode,
    metadata,
  };
}

function asyncEnvelope(metadata) {
  return {
    type: "async",
    status: "Success",
    status_code: 200,
    metadata,
  };
}

function errorEnvelope(message, statusCode = 404) {
  return {
    type: "error",
    status: message,
    status_code: statusCode,
    metadata: null,
  };
}

/**
 * Piecewise-hold drift (no sine). Holds a level for ~periodMs, then jumps
 * toward a new target so sparklines look angular instead of curved.
 */
function drift(periodMs, amplitude, phase = 0) {
  const t = Date.now() / periodMs + phase;
  const step = Math.floor(t);
  // Deterministic pseudo-random in [-1, 1] per step (stable across polls).
  const hash = Math.sin(step * 12.9898 + phase * 78.233) * 43758.5453;
  const level = (hash - Math.floor(hash)) * 2 - 1;
  return 0.5 + 0.5 * level * amplitude;
}

function hostMemoryUsed() {
  const base = MEM_TOTAL * 0.35;
  const swing = MEM_TOTAL * 0.2 * drift(45_000, 1, 0.1);
  const perInst = MEM_TOTAL * 0.08 * LIVE_NAMES.size;
  return Math.min(MEM_TOTAL * 0.92, Math.floor(base + swing + perInst));
}

function diskUsed() {
  const base = DISK_TOTAL * 0.25;
  const swing = DISK_TOTAL * 0.05 * drift(90_000, 1, 0.4);
  const perInst = DISK_TOTAL * 0.04 * LIVE_NAMES.size;
  return Math.min(DISK_TOTAL * 0.9, Math.floor(base + swing + perInst));
}

function instanceMemory(name, index) {
  const vmTotal = Math.floor(MEM_TOTAL / Math.max(4, LIVE_NAMES.size + 1));
  const usage =
    vmTotal * (0.4 + 0.35 * drift(30_000, 1, index * 0.37 + name.length * 0.01));
  return {
    usage: Math.floor(usage),
    usage_peak: Math.floor(usage * 1.15),
    total: vmTotal,
  };
}

function instanceDisk(index) {
  const total = Math.floor(DISK_TOTAL / Math.max(6, LIVE_NAMES.size + 2));
  const usage = Math.floor(
    total * (0.3 + 0.2 * drift(60_000, 1, index * 0.2)),
  );
  return { root: { usage, total } };
}

function listInstances() {
  return [...LIVE_NAMES].map((name) => {
    const index = SEED_INDEX[name] ?? 0;
    return {
      name,
      type: "virtual-machine",
      status: "Running",
      status_code: 103,
      architecture: ARCH,
      profiles: ["exebox"],
      expanded_config: {
        "user.exebox.name": name,
        "user.exebox.hostname": `${name}.exebox.dev`,
        "user.exebox.worker": WORKER_NAME,
        "user.exebox.provider": PROVIDER,
        "user.exebox.pool": "assigned",
      },
      expanded_devices: {
        root: { path: "/", pool: "default", type: "disk" },
        eth0: { name: "eth0", network: "incusbr0", type: "nic" },
      },
      _index: index,
    };
  });
}

function instanceState(name) {
  if (!LIVE_NAMES.has(name)) return null;
  const index = SEED_INDEX[name] ?? 0;
  return {
    status: "Running",
    status_code: 103,
    memory: instanceMemory(name, index),
    cpu: {
      usage: Math.floor(1e9 * (0.05 + 0.4 * drift(20_000, 1, index * 0.5))),
    },
    disk: instanceDisk(index),
    started_at: STARTED_AT[name] ?? new Date(BOOT_MS).toISOString(),
    network: {
      eth0: {
        addresses: [
          {
            family: "inet",
            address: `10.0.${(index % 250) + 1}.${(index % 200) + 10}`,
            netmask: "24",
            scope: "global",
          },
        ],
      },
    },
    processes: 42 + index,
  };
}

function resources() {
  return {
    memory: {
      total: MEM_TOTAL,
      used: hostMemoryUsed(),
    },
    cpu: {
      total: CPU_TOTAL,
    },
    load: { average1min: 0.5, average5min: 0.4, average10min: 0.3, processes: 150 },
    storage: {
      disks: [{ id: "nvme0n1", size: String(DISK_TOTAL), type: "nvme" }],
    },
  };
}

function storagePools() {
  const used = diskUsed();
  return [
    {
      name: "default",
      driver: "dir",
      status: "Created",
      space: { used, total: DISK_TOTAL },
      used_by: [...LIVE_NAMES].map((n) => `/1.0/instances/${n}`),
    },
  ];
}

function storagePoolResources() {
  return {
    space: { used: diskUsed(), total: DISK_TOTAL },
    inodes: { used: 10_000 + LIVE_NAMES.size * 500, total: 1_000_000 },
  };
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

async function handle(req, res) {
  const method = req.method || "GET";
  const url = new URL(req.url || "/", `https://${req.headers.host || "localhost"}`);
  const path = url.pathname.replace(/\/+$/, "") || "/";

  if (path === "/1.0" || path === "/1.0/") {
    sendJson(
      res,
      200,
      envelope({
        api_extensions: [],
        api_status: "stable",
        api_version: "1.0",
        auth: "trusted",
        public: false,
        environment: {
          server_name: WORKER_NAME,
          server_version: "mock-0.1.0",
        },
      }),
    );
    return;
  }

  if (await handleCreated(req, res, method, url, path)) return;

  if (method === "GET" && path === "/1.0/resources") {
    sendJson(res, 200, envelope(resources()));
    return;
  }

  if (method === "GET" && path === "/1.0/storage-pools") {
    const recursion = url.searchParams.get("recursion");
    if (recursion === "1") {
      sendJson(res, 200, envelope(storagePools()));
    } else {
      sendJson(
        res,
        200,
        envelope(storagePools().map((p) => `/1.0/storage-pools/${p.name}`)),
      );
    }
    return;
  }

  const poolResourcesMatch = path.match(
    /^\/1\.0\/storage-pools\/([^/]+)\/resources$/,
  );
  if (method === "GET" && poolResourcesMatch) {
    const pool = decodeURIComponent(poolResourcesMatch[1]);
    if (pool !== "default") {
      sendJson(res, 404, errorEnvelope(`Storage pool not found: ${pool}`, 404));
      return;
    }
    sendJson(res, 200, envelope(storagePoolResources()));
    return;
  }

  if (method === "GET" && path === "/1.0/instances") {
    const recursion = url.searchParams.get("recursion");
    const instances = [
      ...listInstances().map(({ _index, ...rest }) => rest),
      ...createdIn("default").map(createdView),
    ];
    if (recursion === "1") {
      sendJson(res, 200, envelope(instances));
    } else {
      sendJson(
        res,
        200,
        envelope(instances.map((i) => `/1.0/instances/${i.name}`)),
      );
    }
    return;
  }

  const instanceStateMatch = path.match(/^\/1\.0\/instances\/([^/]+)\/state$/);
  if (instanceStateMatch) {
    const name = decodeURIComponent(instanceStateMatch[1]);
    if (method === "GET") {
      const state = instanceState(name);
      if (!state) {
        sendJson(res, 404, errorEnvelope(`Instance not found: ${name}`, 404));
        return;
      }
      sendJson(res, 200, envelope(state));
      return;
    }
    if (method === "PUT") {
      if (!LIVE_NAMES.has(name)) {
        sendJson(res, 404, errorEnvelope(`Instance not found: ${name}`, 404));
        return;
      }
      // Accept stop/start; mock keeps instances "Running" until DELETE.
      await readBody(req);
      sendJson(
        res,
        200,
        asyncEnvelope({
          id: `op-stop-${name}`,
          status: "Success",
          status_code: 200,
        }),
      );
      return;
    }
  }

  const instanceMatch = path.match(/^\/1\.0\/instances\/([^/]+)$/);
  if (instanceMatch) {
    const name = decodeURIComponent(instanceMatch[1]);
    if (method === "GET") {
      const inst = listInstances()
        .map(({ _index, ...rest }) => rest)
        .find((i) => i.name === name);
      if (!inst) {
        sendJson(res, 404, errorEnvelope(`Instance not found: ${name}`, 404));
        return;
      }
      sendJson(res, 200, envelope(inst));
      return;
    }
    if (method === "DELETE") {
      if (!LIVE_NAMES.has(name)) {
        sendJson(res, 404, errorEnvelope(`Instance not found: ${name}`, 404));
        return;
      }
      LIVE_NAMES.delete(name);
      sendJson(
        res,
        200,
        asyncEnvelope({
          id: `op-delete-${name}`,
          status: "Success",
          status_code: 200,
        }),
      );
      return;
    }
  }

  const opWaitMatch = path.match(/^\/1\.0\/operations\/([^/]+)\/wait$/);
  if (method === "GET" && opWaitMatch) {
    sendJson(
      res,
      200,
      envelope({
        id: decodeURIComponent(opWaitMatch[1]),
        status: "Success",
        status_code: 200,
      }),
    );
    return;
  }

  sendJson(res, 404, errorEnvelope(`Not found: ${path}`, 404));
}

const server = https.createServer(
  {
    key: tlsKey,
    cert: tlsCert,
    ca: tlsCa,
    requestCert: true,
    rejectUnauthorized: true,
  },
  handle,
);

server.listen(PORT, "0.0.0.0", () => {
  console.log(
    `mock-incus ${WORKER_NAME} (${PROVIDER}/${ARCH}) listening on :${PORT} ` +
      `instances=${LIVE_NAMES.size}`,
  );
});
