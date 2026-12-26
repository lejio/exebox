/** The built service as a process, against local/mock-incus and a fake GitHub. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, generateKeyPairSync, randomBytes, X509Certificate } from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import { createCA, createCert } from "../local/gen_temp_certs.mjs";
import { IncusClient } from "../../ci-runner/dist/incus.js";
import { FakeGitHub } from "./fake_github.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const REPO = "carbon-ide/carbonide-app";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "exebox-ci-"));
const children = [];
let gh;
let tls;
let incusPort;
let armPort;
let deadPort;
const TOKEN = randomBytes(32).toString("hex");
const CONTROL = randomBytes(32).toString("hex");
let controlOn = true;
let port;
let service;

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const { port: p } = s.address();
      s.close(() => resolve(p));
    });
  });
}

async function until(what, check, ms = 10_000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try {
      const value = await check();
      if (value) return value;
    } catch (err) {
      last = err;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`timed out: ${what}${last ? ` (${last.message})` : ""}\n${service?.output ?? ""}`);
}

function incus(method, urlPath, at = incusPort) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      { host: "127.0.0.1", port: at, path: urlPath, method, cert: tls.cert, key: tls.key, rejectUnauthorized: false },
      (res) => {
        let text = "";
        res.on("data", (d) => (text += d));
        res.on("end", () => resolve(JSON.parse(text).metadata));
      },
    );
    req.on("error", reject);
    req.end();
  });
}
const vms = (at) => incus("GET", "/__mock/instances", at);
const ready = (n = 1) =>
  until(`${n} started runner(s)`, async () => {
    const all = await vms();
    return all.length === n && all.every((v) => v.execs.length === 1) && all;
  });
const noVms = () => until("no VMs", async () => (await vms()).length === 0);
const jitOf = (vm) => vm.files["/home/runner/.jitconfig"].content;

function start(file, env) {
  const child = spawn(process.execPath, [file], { env: { PATH: process.env.PATH, ...env } });
  child.output = "";
  child.stdout.on("data", (d) => (child.output += d));
  child.stderr.on("data", (d) => (child.output += d));
  children.push(child);
  return child;
}

/** One VM worker, plus one that is always down. */
const workers = (changes = {}) => [
  { name: "exebox-oci-b", endpoint: `https://127.0.0.1:${deadPort}`, fingerprint: tls.fingerprint, arch: "arm64", isolation: "container", slots: 1 },
  { name: "exebox-contabo", endpoint: `https://127.0.0.1:${incusPort}`, fingerprint: tls.fingerprint, arch: "x64", isolation: "virtual-machine", slots: 2, ...changes },
];

async function startService(list = workers()) {
  port = await freePort();
  fs.writeFileSync(path.join(tmp, "workers.json"), JSON.stringify(list));
  service = start(path.join(ROOT, "ci-runner/dist/index.js"), {
    EXEBOX_CI_PORT: String(port),
    EXEBOX_CI_REPO: REPO,
    EXEBOX_CI_TICK_SEC: "3600", // Only webhooks and start-up trigger work.
    EXEBOX_CI_GITHUB_API_URL: gh.url,
    EXEBOX_CI_APP_ID: "7",
    EXEBOX_CI_INSTALLATION_ID: "42",
    EXEBOX_CI_APP_KEY_FILE: path.join(tmp, "app-key"),
    EXEBOX_CI_WEBHOOK_SECRET_FILE: path.join(tmp, "secret"),
    EXEBOX_CI_WORKERS_FILE: path.join(tmp, "workers.json"),
    EXEBOX_CI_TELEMETRY_TOKEN_FILE: path.join(tmp, "telemetry-token"),
    ...(controlOn && { EXEBOX_CI_CONTROL_TOKEN_FILE: path.join(tmp, "control-token") }),
    EXEBOX_CI_SWITCHES_FILE: path.join(tmp, "switches.json"),
    EXEBOX_CI_HISTORY_FILE: path.join(tmp, "history.json"),
    EXEBOX_CI_SAMPLE_SEC: "1",
    EXEBOX_CI_INCUS_CERT_FILE: path.join(tmp, "client.crt.copy"),
    EXEBOX_CI_INCUS_KEY_FILE: path.join(tmp, "client.key.copy"),
  });
  await until("service health", async () => (await fetch(`http://127.0.0.1:${port}/health`)).ok);
}

async function stopService() {
  const done = new Promise((r) => service.once("exit", r));
  service.kill("SIGTERM");
  await done;
}

before(async () => {
  const ca = createCA(tmp);
  const server = createCert(tmp, "server", { cn: "mock", sans: ["IP:127.0.0.1"], ca });
  const client = createCert(tmp, "client", { cn: "exebox-ci", sans: [], ca, client: true });
  tls = {
    cert: fs.readFileSync(client.cert),
    key: fs.readFileSync(client.key),
    fingerprint: new X509Certificate(fs.readFileSync(server.cert)).fingerprint256,
  };
  fs.writeFileSync(path.join(tmp, "client.crt.copy"), tls.cert);
  fs.writeFileSync(path.join(tmp, "client.key.copy"), tls.key);
  const app = generateKeyPairSync("rsa", { modulusLength: 2048 });
  fs.writeFileSync(path.join(tmp, "app-key"), app.privateKey.export({ type: "pkcs1", format: "pem" }));
  const secret = randomBytes(32).toString("hex");
  fs.writeFileSync(path.join(tmp, "secret"), `${secret}\n`);
  fs.writeFileSync(
    path.join(tmp, "telemetry-token"),
    `sha256:${createHash("sha256").update(TOKEN).digest("hex")}\n`,
  );
  fs.writeFileSync(
    path.join(tmp, "control-token"),
    `sha256:${createHash("sha256").update(CONTROL).digest("hex")}\n`,
  );

  gh = new FakeGitHub({ repo: REPO, publicKey: app.publicKey, secret });
  await gh.start();
  [incusPort, armPort, deadPort] = [await freePort(), await freePort(), await freePort()];
  for (const p of [incusPort, armPort]) {
    start(path.join(ROOT, "local/mock-incus/server.mjs"), {
      PORT: String(p),
      TLS_CERT: server.cert,
      TLS_KEY: server.key,
      TLS_CA: ca.cert,
      MOCK_BOOT_MS: "200",
      MOCK_DEBUG: "1",
    });
    await until("mock Incus", () => vms(p));
  }
  await startService();
});

after(() => {
  for (const c of children) c.kill("SIGKILL");
  gh?.stop();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("a queued job runs in one fresh VM that is then deleted", async () => {
  const job = gh.queueJob();
  assert.equal(await gh.webhook(port, job), 202);
  const [vm] = await ready();

  assert.equal(vm.project, "exebox-ci");
  assert.equal(vm.type, "virtual-machine");
  assert.deepEqual(vm.source, { type: "image", alias: "ci-runner" });
  assert.deepEqual(vm.execs, [["systemctl", "start", "--no-block", "exebox-ci-runner.service"]]);
  const file = vm.files["/home/runner/.jitconfig"];
  assert.equal(file.mode, "0600");
  assert.equal(file.uid, "1001");
  assert.doesNotMatch(JSON.stringify(vm.config), /jit-secret/, "no credential in the VM config");

  gh.assign(job, jitOf(vm));
  await gh.webhook(port, job);
  gh.finish(job);
  await gh.webhook(port, job);
  await noVms();
  assert.equal(gh.runners.size, 0);
});

test("three jobs run two at a time, each in its own VM", async () => {
  const jobs = [gh.queueJob(), gh.queueJob(), gh.queueJob()];
  for (const job of jobs) await gh.webhook(port, job);
  const first = await ready(2);
  gh.assign(jobs[0], jitOf(first[0]));
  gh.assign(jobs[1], jitOf(first[1]));
  await gh.webhook(port, jobs[0]);
  await new Promise((r) => setTimeout(r, 500));
  assert.equal((await vms()).length, 2);

  gh.finish(jobs[0]);
  await gh.webhook(port, jobs[0]);
  const third = await until("VM for the third job", async () =>
    (await vms()).find((v) => v.execs.length && !first.some((f) => f.name === v.name)));
  gh.assign(jobs[2], jitOf(third));
  for (const job of jobs.slice(1)) {
    gh.finish(job);
    await gh.webhook(port, job);
  }
  await noVms();
});

test("bad webhooks are refused and create nothing", async () => {
  const job = gh.queueJob();
  assert.equal(await gh.webhook(port, job, { secret: "x".repeat(40) }), 401);
  assert.equal(await gh.webhook(port, job, { event: "push" }), 202);
  assert.equal(await gh.webhook(port, job, { repo: "stranger/other" }), 202);
  const url = `http://127.0.0.1:${port}/webhook`;
  assert.equal((await fetch(url, { method: "POST", body: "{}" })).status, 401);
  assert.equal((await fetch(url)).status, 404);
  const big = await fetch(url, { method: "POST", body: "x".repeat(2 * 1024 * 1024) })
    .then((r) => r.status, () => "closed");
  assert.ok(big === 413 || big === "closed");
  await new Promise((r) => setTimeout(r, 300));
  assert.equal((await vms()).length, 0);
  gh.finish(job);
});

test("a replayed webhook for a finished job, or a fork job, creates nothing", async () => {
  const done = gh.queueJob();
  gh.finish(done);
  assert.equal(await gh.webhook(port, { ...done, status: "queued" }), 202);
  const fork = gh.queueJob({ headRepo: "stranger/carbonide-app" });
  assert.equal(await gh.webhook(port, fork), 202);
  await until("denial in the log", () => /comes from a fork/.test(service.output));
  assert.equal((await vms()).length, 0);
  gh.finish(fork);
});

test("a restart keeps the running VM; a powered-off VM is deleted", async () => {
  const job = gh.queueJob();
  await gh.webhook(port, job);
  const [vm] = await ready();
  gh.assign(job, jitOf(vm));
  await stopService();
  await startService();
  await gh.webhook(port, job);
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual((await vms()).map((v) => v.name), [vm.name]);

  // The guest powers off after its job. No "completed" webhook arrives.
  gh.finish(job);
  await incus("POST", `/__mock/poweroff/${vm.name}?project=exebox-ci`);
  await stopService();
  await startService();
  await noVms();
});

test("a server with the wrong fingerprint is refused", async () => {
  await stopService();
  const job = gh.queueJob();
  await startService(workers({ fingerprint: "ab".repeat(32) }));
  await until("mismatch in the log", () => /fingerprint mismatch/.test(service.output));
  assert.equal((await vms()).length, 0);
  gh.finish(job);
});

test("a server that accepts but never answers hits the connect timeout", async () => {
  const sockets = [];
  const silent = net.createServer((s) => sockets.push(s));
  await new Promise((r) => silent.listen(0, "127.0.0.1", r));
  const client = new IncusClient(
    { incus: { cert: tls.cert, key: tls.key, project: "p", image: "i" }, readyTimeoutMs: 1000 },
    { endpoint: `https://127.0.0.1:${silent.address().port}`, fingerprint: "ab".repeat(32), isolation: "container" },
    300,
  );
  const began = Date.now();
  await assert.rejects(client.list(), /connect timeout/);
  assert.ok(Date.now() - began < 2_000);
  sockets.forEach((s) => s.destroy());
  silent.close();
});

test("an arm64 job runs in a container on another worker, and telemetry shows it", async () => {
  await stopService();
  const [dead, contabo] = workers();
  await startService([
    dead,
    contabo,
    { name: "exebox-oci-a", endpoint: `https://127.0.0.1:${armPort}`, fingerprint: tls.fingerprint, arch: "arm64", isolation: "container", slots: 1 },
  ]);
  const job = gh.queueJob({ labels: ["exebox", "arm64"] });
  await gh.webhook(port, job);
  const [box] = await until("a container", async () => {
    const all = await vms(armPort);
    return all.length === 1 && all[0].execs.length === 1 && all;
  });
  assert.equal(box.type, "container");
  assert.equal((await vms()).length, 0, "nothing on the x64 worker");
  const runner = gh.assign(job, jitOf(box));
  assert.deepEqual(runner.labels, ["self-hosted", "linux", "arm64", "exebox"]);
  await gh.webhook(port, job);

  const base = `http://127.0.0.1:${port}/telemetry/v1`;
  const get = async (p, token = TOKEN, method = "GET") => {
    const res = await fetch(base + p, { method, headers: { Authorization: `Bearer ${token}` } });
    return { status: res.status, body: await res.json() };
  };
  assert.equal((await fetch(`${base}/overview`)).status, 401);
  assert.equal((await get("/overview", "wrong")).status, 401);
  assert.equal((await get("/overview", TOKEN, "POST")).status, 405);
  assert.equal((await get("/jobs?limit=0")).status, 400);
  assert.equal((await get("/jobs/1")).status, 404);

  await until("two samples", async () => (await get(`/jobs/${job.id}`)).body.job?.samples.length >= 2);
  const { body } = await get("/overview");
  assert.equal(body.schema, 1);
  assert.deepEqual(body.workers.map((w) => [w.name, w.online, w.slots.used]), [
    ["exebox-oci-b", false, null],
    ["exebox-contabo", true, 0],
    ["exebox-oci-a", true, 1],
  ]);
  assert.equal(body.workers[2].load.cpus, 4);
  gh.finish(job);
  await gh.webhook(port, job);
  await until("the container is gone", async () => (await vms(armPort)).length === 0);

  const { job: record } = (await get(`/jobs/${job.id}`)).body;
  assert.equal(record.worker, "exebox-oci-a");
  assert.equal(record.result, "success");
  assert.ok(record.usage.cpu_percent_avg > 30 && record.usage.cpu_percent_avg < 70);
  const all = JSON.stringify([body, (await get("/jobs")).body, record]);
  assert.doesNotMatch(all, /jit-secret|127\.0\.0\.1|fingerprint/);
});

test("control API: switches a worker off, survives a restart, and needs its own token", async () => {
  await stopService();
  await startService();
  const put = async (p, body, { token = CONTROL, method = "PUT" } = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}/control/v1${p}`, {
      method,
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: method === "GET" ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const overview = async () =>
    (await fetch(`http://127.0.0.1:${port}/telemetry/v1/overview`, {
      headers: { Authorization: `Bearer ${TOKEN}` },
    })).json();
  const enabledIn = (o) => Object.fromEntries(o.workers.map((w) => [w.name, w.enabled]));
  const W = "/workers/exebox-contabo";

  const before = await overview();
  assert.equal(before.preferred, null);
  assert.deepEqual(enabledIn(before), { "exebox-oci-b": true, "exebox-contabo": true });

  for (const [want, ...args] of [
    [401, W, { enabled: false }, { token: TOKEN }],
    [401, W, { enabled: false }, { token: null }],
    [405, W, null, { method: "GET" }],
    [405, "/preferred", { worker: null }, { method: "POST" }],
    [404, "/workers/nope", { enabled: false }],
    [404, "/preferred", { worker: "nope" }],
    [404, "/other", {}],
    [400, W, { enabled: "false" }],
    [400, W, { enabled: false, slots: 99 }],
    [400, W, "{"],
    [400, W, "null"],
    [400, W, ""],
    [400, "/preferred", {}],
    [400, "/preferred", { worker: 1 }],
    [400, W, `{"enabled":false}${" ".repeat(5000)}`],
  ]) {
    const r = await put(...args);
    assert.equal(r.status, want, JSON.stringify(args));
    assert.equal(typeof r.body.error, "string");
  }
  assert.deepEqual(enabledIn(await overview()), enabledIn(before), "nothing changed");
  const readOnly = await fetch(`http://127.0.0.1:${port}/telemetry/v1/overview`, {
    headers: { Authorization: `Bearer ${CONTROL}` },
  });
  assert.equal(readOnly.status, 401, "the control token cannot read telemetry");

  const off = await put(W, { enabled: false });
  assert.equal(off.status, 200);
  assert.equal(enabledIn(off.body)["exebox-contabo"], false);
  assert.deepEqual(Object.keys(off.body), Object.keys(before));
  assert.equal((await put("/preferred", { worker: "exebox-contabo" })).body.preferred, "exebox-contabo");

  const job = gh.queueJob();
  await gh.webhook(port, job);
  await new Promise((r) => setTimeout(r, 1_000));
  assert.equal((await vms()).length, 0);

  await stopService();
  await startService();
  const after = await overview();
  assert.equal(after.preferred, "exebox-contabo");
  assert.equal(enabledIn(after)["exebox-contabo"], false);

  await put(W, { enabled: true });
  const [vm] = await until("a VM once enabled", async () => {
    const all = await vms();
    return all.length === 1 && all[0].execs.length === 1 && all;
  });
  gh.assign(job, jitOf(vm));
  gh.finish(job);
  await gh.webhook(port, job);
  await until("the VM is gone", async () => (await vms()).length === 0);
  assert.equal((await put("/preferred", { worker: null })).body.preferred, null);

  await stopService();
  controlOn = false;
  await startService();
  assert.equal((await put(W, { enabled: false })).status, 404, "off without a token");
  controlOn = true;
});

test("least privilege and no secrets in the logs", () => {
  assert.deepEqual(gh.violations, []);
  for (const request of gh.tokenRequests) {
    assert.deepEqual(request, {
      repositories: ["carbonide-app"],
      permissions: { actions: "read", organization_self_hosted_runners: "write" },
    });
  }
  const logs = children.map((c) => c.output).join("\n");
  assert.doesNotMatch(logs, /jit-secret|installation-token|PRIVATE KEY/);
  assert.equal(logs.includes(TOKEN), false);
  assert.equal(logs.includes(CONTROL), false);
});
