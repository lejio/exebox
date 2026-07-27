#!/usr/bin/env node
/**
 * Minimal Incus HTTPS API mock for the Exebox dashboard BFF.
 * Implements dashboard GETs plus stop/delete for environment purge (mTLS).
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
    const instances = listInstances().map(({ _index, ...rest }) => rest);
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
