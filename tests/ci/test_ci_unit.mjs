/** Rules of ci-runner with in-memory GitHub and Incus servers: no network, fake clock. */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { parseWorkers } from "../../ci-runner/dist/config.js";
import { Controller } from "../../ci-runner/dist/controller.js";
import { denyReason, matchesLabels, runnerLabels } from "../../ci-runner/dist/policy.js";
import { runToCheck } from "../../ci-runner/dist/server.js";
import { verifySignature } from "../../ci-runner/dist/signature.js";
import { Switches } from "../../ci-runner/dist/switches.js";
import { Telemetry } from "../../ci-runner/dist/telemetry.js";

const REPO = "carbon-ide/carbonide-app";
const MIN = 60_000;
const cfg = {
  repo: REPO,
  label: "exebox",
  workflows: [".github/workflows/ci.yml"],
  events: ["push", "pull_request"],
  maxAgeMs: 40 * MIN,
  idleMs: 10 * MIN,
};
const run = { id: 1, event: "push", path: ".github/workflows/ci.yml", headRepo: REPO };

/** By default one worker with two slots, like the first design. */
const ONE = [{ name: "contabo", arch: "x64", isolation: "virtual-machine", slots: 2 }];
const THREE = [
  { name: "oci-a", arch: "arm64", isolation: "container", slots: 1 },
  { name: "oci-b", arch: "arm64", isolation: "container", slots: 1 },
  { name: "contabo", arch: "x64", isolation: "virtual-machine", slots: 1 },
];

function world(workers = ONE) {
  const w = {
    now: 1_000_000_000_000,
    log: [],
    jobs: [],
    hints: [],
    runners: new Map(),
    vms: new Map(),
    started: [],
    created: 0,
    githubDown: false,
    down: new Set(),
    createError: null,
    destroyError: null,
    onReady: null,
    nextId: 1,
    telemetry: null,
    onJit: null,
    file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ci-switches-")), "s.json"),
  };
  const github = {
    async jobs(runIds) {
      if (w.githubDown) throw new Error("HTTP 503");
      w.hints.push(runIds);
      return w.jobs;
    },
    async createJitRunner(name, labels) {
      const id = w.nextId++;
      w.runners.set(id, { name, labels, busy: false });
      await w.onJit?.();
      return { id, jitConfig: `jit-secret-${id}` };
    },
    async getRunner(id) {
      return w.runners.get(id) ?? null;
    },
    async removeRunner(id) {
      if (w.githubDown) throw new Error("HTTP 503");
      if (w.runners.get(id)?.busy) return false;
      w.runners.delete(id);
      return true;
    },
  };
  const hostOf = (worker) => {
    const up = () => {
      if (w.down.has(worker)) throw new Error("connect timeout");
    };
    return {
      async list() {
        up();
        return [...w.vms.values()].filter((v) => v.worker === worker).map((v) => ({ ...v }));
      },
      async usage() {
        up();
        return { cpuNs: (w.now - 1_000_000_000_000) * 5e5, memoryBytes: 1000 };
      },
      async load() {
        up();
        return { cpus: 4, load1: 0.5, memoryTotalBytes: 8, memoryUsedBytes: 2 };
      },
      async create(name, createdAt) {
        up();
        w.created += 1;
        if (w.createError) throw new Error(w.createError);
        w.vms.set(name, { name, worker, createdAt, status: "Running", runnerId: null });
      },
      async waitReady() {
        await w.onReady?.();
      },
      async setRunnerId(name, id) {
        w.vms.get(name).runnerId = id;
      },
      async startRunner(name, jit) {
        up();
        w.started.push([name, jit]);
      },
      async destroy(name) {
        up();
        if (w.destroyError) throw new Error(w.destroyError);
        w.vms.delete(name);
      },
    };
  };
  w.hosts = new Map(workers.map((x) => [x.name, hostOf(x.name)]));
  w.restart = (names = workers.map((x) => x.name)) => {
    w.switches = new Switches(w.file, names, (m) => w.log.push(m), () => w.now);
    w.controller = new Controller(
      cfg,
      github,
      workers.map((x) => ({ cfg: x, host: w.hosts.get(x.name) })),
      w.telemetry,
      w.switches,
      (m) => w.log.push(m),
      () => w.now,
    );
  };
  w.restart();
  w.pass = async () => {
    void w.controller.kick();
    await w.controller.settle();
  };
  w.queue = (extra = {}) => {
    const job = {
      id: w.nextId++, name: "ci", status: "queued", conclusion: null, attempt: 1,
      url: "https://github.com/x", branch: "main", sha: "abc", labels: ["exebox"],
      createdAt: new Date(w.now).toISOString(), startedAt: null, completedAt: null,
      runnerName: null, run, ...extra,
    };
    w.jobs.push(job);
    return job;
  };
  w.take = (job, vm = [...w.vms.values()][0]) => {
    job.status = "in_progress";
    job.startedAt = new Date(w.now).toISOString();
    job.runnerName = vm.name;
    w.runners.get(vm.runnerId).busy = true;
    return vm;
  };
  w.on = () => [...w.vms.values()].map((v) => v.worker).sort();
  return w;
}

test("signature: only the right secret and exact body pass", () => {
  const body = Buffer.from('{"a":1}');
  const sig = `sha256=${createHmac("sha256", "s").update(body).digest("hex")}`;
  assert.equal(verifySignature("s", body, sig), true);
  assert.equal(verifySignature("other", body, sig), false);
  assert.equal(verifySignature("s", Buffer.from('{"a":2}'), sig), false);
  assert.equal(verifySignature("s", body, undefined), false);
  assert.equal(verifySignature("s", body, "sha256=short"), false);
  assert.equal(verifySignature("", body, sig), false);
});

test("labels: the job must ask for ours and nothing we lack", () => {
  const fits = (job, arch = "x64") => matchesLabels(job, runnerLabels("exebox", arch), "exebox");
  assert.equal(fits(["exebox"]), true);
  assert.equal(fits(["exebox"], "arm64"), true);
  assert.equal(fits(["self-hosted", "Linux", "X64", "Exebox"]), true);
  assert.equal(fits(["exebox", "arm64"]), false);
  assert.equal(fits(["exebox", "arm64"], "arm64"), true);
  assert.equal(fits(["self-hosted"]), false);
  assert.equal(fits(["exebox", "gpu"]), false);
  assert.equal(fits(["ubuntu-latest"]), false);
});

test("policy: forks, other events and other workflows are denied", () => {
  assert.equal(denyReason(run, cfg), null);
  assert.equal(denyReason({ ...run, path: `${run.path}@refs/heads/main` }, cfg), null);
  assert.match(denyReason({ ...run, headRepo: "stranger/carbonide-app" }, cfg), /fork/);
  assert.match(denyReason({ ...run, headRepo: null }, cfg), /fork/);
  assert.match(denyReason({ ...run, event: "pull_request_target" }, cfg), /event/);
  assert.match(denyReason({ ...run, path: ".github/workflows/claude.yml" }, cfg), /workflow/);
});

test("workers file: bad entries are refused", () => {
  const ok = { name: "a", endpoint: "https://h:1/", fingerprint: "AB:".repeat(31) + "AB", arch: "arm64", isolation: "container", slots: 1 };
  const [w] = parseWorkers(JSON.stringify([ok]));
  assert.equal(w.fingerprint, "ab".repeat(32));
  assert.equal(w.endpoint, "https://h:1");
  for (const bad of [
    { fingerprint: "" }, { arch: "amd64" }, { isolation: "vm" }, { slots: -1 },
    { slots: "1" }, { endpoint: "http://h" }, { name: "A b" },
  ]) {
    assert.throws(() => parseWorkers(JSON.stringify([{ ...ok, ...bad }])), JSON.stringify(bad));
  }
  assert.throws(() => parseWorkers(JSON.stringify([ok, ok])), /twice/);
  assert.throws(() => parseWorkers("[]"));
});

test("webhook payload: other repositories, labels and shapes are ignored", () => {
  const cfg = { repo: REPO, accepts: (labels) => labels.includes("exebox") };
  const ok = { repository: { full_name: REPO }, workflow_job: { run_id: 5, labels: ["exebox"] } };
  assert.equal(runToCheck(ok, cfg), 5);
  assert.equal(runToCheck({ ...ok, repository: { full_name: "x/y" } }, cfg), null);
  assert.equal(runToCheck({ ...ok, workflow_job: { run_id: 5, labels: ["ubuntu-latest"] } }, cfg), null);
  for (const bad of [null, 1, [], {}, { ...ok, workflow_job: { run_id: "5", labels: [] } }]) {
    assert.equal(runToCheck(bad, cfg), null);
  }
});

test("one job gets one VM, which is deleted when the job ends", async () => {
  const w = world();
  const job = w.queue();
  await w.pass();
  assert.equal(w.vms.size, 1);
  assert.equal(w.started.length, 1);
  await w.pass();
  assert.equal(w.created, 1, "a second look must not create another VM");
  w.take(job);
  await w.pass();
  assert.equal(w.vms.size, 1, "a VM with a running job is kept");
  job.status = "completed";
  await w.pass();
  assert.equal(w.vms.size, 0);
  assert.equal(w.created, 1);
});

test("many triggers at once still create one VM per job", async () => {
  const w = world();
  w.queue();
  for (let i = 0; i < 10; i += 1) void w.controller.kick();
  await w.controller.settle();
  assert.equal(w.created, 1);
});

test("the cap holds, and a waiting job gets a VM when one is freed", async () => {
  const w = world();
  const jobs = [w.queue(), w.queue(), w.queue()];
  await w.pass();
  assert.equal(w.vms.size, 2);
  const [a, b] = [...w.vms.values()];
  w.take(jobs[0], a);
  w.take(jobs[1], b);
  await w.pass();
  assert.equal(w.vms.size, 2);
  jobs[0].status = "completed";
  await w.pass();
  assert.equal(w.vms.size, 2);
  assert.equal(w.vms.has(a.name), false, "the used VM is not reused");
  assert.equal(w.created, 3);
});

test("denied jobs get no VM, and the reason is logged once", async () => {
  const w = world();
  w.queue({ run: { ...run, headRepo: "stranger/carbonide-app" } });
  await w.pass();
  await w.pass();
  assert.equal(w.created, 0);
  assert.equal(w.log.filter((l) => /comes from a fork/.test(l)).length, 1);
});

const FORK = { ...run, headRepo: "stranger/carbonide-app" };

test("a fork job that takes a trusted job's runner loses its VM", async () => {
  const w = world();
  w.queue();
  await w.pass();
  const vm = w.take(w.queue({ run: FORK }));
  await w.pass();
  assert.equal(w.vms.has(vm.name), false);
  assert.equal(w.vms.size, 1, "the trusted job gets a new VM");
});

test("while a fork job waits for our label, no runner is offered at all", async () => {
  const w = world();
  w.queue();
  await w.pass();
  assert.equal(w.vms.size, 1);
  const fork = w.queue({ run: FORK });
  await w.pass();
  await w.pass();
  assert.equal(w.vms.size, 0, "the idle runner is withdrawn");
  assert.equal(w.runners.size, 0);
  assert.equal(w.log.filter((l) => /on hold/.test(l)).length, 1);
  fork.status = "completed";
  await w.pass();
  assert.equal(w.vms.size, 1);
});

test("a fork job that appears during a create stops that runner", async () => {
  const w = world();
  w.queue();
  w.onReady = async () => {
    w.onReady = null;
    w.queue({ run: FORK });
    await w.controller.kick();
  };
  await w.pass();
  assert.equal(w.created, 1);
  assert.equal(w.runners.size, 0, "it was never registered with GitHub");
  assert.equal(w.vms.size, 0);
});

test("a VM is deleted when GitHub has dropped its runner", async () => {
  const w = world();
  w.queue();
  await w.pass();
  w.jobs = [];
  w.runners.clear();
  await w.pass();
  assert.equal(w.vms.size, 0);
});

test("a cancelled job's idle VM is removed, unless its runner is busy", async () => {
  const w = world();
  w.queue();
  await w.pass();
  w.jobs = [];
  const [runner] = w.runners.values();
  runner.busy = true;
  await w.pass();
  assert.equal(w.vms.size, 1);
  runner.busy = false;
  await w.pass();
  assert.equal(w.vms.size, 0);
  assert.equal(w.runners.size, 0);
});

test("a runner that never takes its job is replaced after the idle limit", async () => {
  const w = world();
  w.queue();
  await w.pass();
  const [old] = w.vms.keys();
  w.now += 11 * MIN;
  await w.pass();
  assert.equal(w.vms.has(old), false);
  assert.equal(w.vms.size, 1);
});

test("an old VM is deleted even when busy and GitHub is down", async () => {
  const w = world();
  w.take(w.queue(), (await w.pass(), undefined));
  w.githubDown = true;
  w.now += 39 * MIN;
  await w.pass();
  assert.equal(w.vms.size, 1);
  w.now += 2 * MIN;
  await w.pass();
  assert.equal(w.vms.size, 0);
});

test("after a restart, running VMs are kept and half-made ones deleted", async () => {
  const w = world();
  const job = w.queue();
  await w.pass();
  const vm = w.take(job);
  w.vms.set("ci-half", { name: "ci-half", worker: "contabo", createdAt: w.now, status: "Running", runnerId: null });
  w.restart();
  await w.pass();
  assert.deepEqual([...w.vms.keys()], [vm.name]);
  assert.equal(w.created, 1);
});

test("failed creates clean up and back off", async () => {
  const w = world([{ ...ONE[0], slots: 1 }]);
  w.queue();
  w.createError = "no space";
  await w.pass();
  await w.pass();
  assert.equal(w.created, 1, "no retry inside the backoff");
  w.now += 16_000;
  w.createError = null;
  await w.pass();
  assert.equal(w.vms.size, 1);
});

test("a VM that cannot be deleted still counts towards the cap", async () => {
  const w = world([{ ...ONE[0], slots: 1 }]);
  const job = w.queue();
  await w.pass();
  w.take(job);
  job.status = "completed";
  w.queue();
  w.destroyError = "stuck";
  await w.pass();
  assert.equal(w.created, 1);
  w.destroyError = null;
  await w.pass();
  assert.equal(w.created, 2);
  assert.equal(w.vms.size, 1);
});

test("JIT configs are never logged", async () => {
  const w = world();
  w.queue();
  await w.pass();
  assert.ok(w.log.length > 0);
  assert.doesNotMatch(w.log.join("\n"), /jit-secret/);
});

test("jobs are spread over the workers, each within its own cap", async () => {
  const w = world(THREE);
  for (let i = 0; i < 5; i += 1) w.queue();
  await w.pass();
  assert.deepEqual(w.on(), ["contabo", "oci-a", "oci-b"]);
  const labels = [...w.runners.values()].map((r) => r.labels[2]).sort();
  assert.deepEqual(labels, ["arm64", "arm64", "x64"], "runners carry their worker's architecture");
});

test("the worker with the most free slots is used first", async () => {
  const w = world([{ ...THREE[0] }, { ...THREE[1], slots: 3 }]);
  w.queue();
  w.queue();
  await w.pass();
  assert.deepEqual(w.on(), ["oci-b", "oci-b"]);
});

test("a job that names an architecture only gets that architecture", async () => {
  const w = world(THREE);
  w.queue({ labels: ["exebox", "x64"] });
  w.queue({ labels: ["exebox", "x64"] });
  await w.pass();
  assert.deepEqual(w.on(), ["contabo"], "the second waits although ARM slots are free");
});

test("a picky job is paired before one that fits anywhere", async () => {
  const w = world(THREE);
  w.queue({ labels: ["exebox", "x64"] });
  await w.pass();
  w.jobs = [];
  w.queue();
  w.queue({ labels: ["exebox", "x64"] });
  await w.pass();
  assert.deepEqual(w.on(), ["contabo", "oci-a"]);
});

test("with one worker down, the others carry on, and it is used again later", async () => {
  const w = world(THREE);
  w.down.add("oci-a");
  for (let i = 0; i < 3; i += 1) w.queue();
  await w.pass();
  assert.deepEqual(w.on(), ["contabo", "oci-b"]);
  assert.equal(w.controller.status().find((x) => x.cfg.name === "oci-a").online, false);
  assert.equal(w.log.filter((l) => /oci-a: offline/.test(l)).length, 1);
  w.down.clear();
  w.now += 31_000;
  await w.pass();
  assert.deepEqual(w.on(), ["contabo", "oci-a", "oci-b"]);
});

test("a worker that goes down with an idle runner is replaced elsewhere", async () => {
  const w = world(THREE);
  w.queue();
  await w.pass();
  assert.deepEqual(w.on(), ["oci-a"]);
  w.down.add("oci-a");
  await w.pass();
  assert.deepEqual(w.on(), ["oci-a", "oci-b"]);
  w.down.clear();
  w.now += 31_000;
  await w.pass();
  assert.equal(w.vms.size, 1, "the extra runner is removed once it is back");
});

test("a worker that fails to create backs off and another takes the job", async () => {
  const w = world(THREE);
  w.queue();
  const broken = w.hosts.get("oci-a");
  broken.create = async () => { throw new Error("image missing"); };
  await w.pass();
  assert.deepEqual(w.on(), ["oci-b"]);
});

test("telemetry: job times, worker, usage and history", async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ci-history-")), "h.json");
  const w = world(THREE);
  w.telemetry = new Telemetry(file, () => w.now, (m) => w.log.push(m));
  w.restart();
  const source = { status: () => w.controller.status(), hosts: w.hosts };
  const job = w.queue();
  w.queue({ run: FORK, labels: ["exebox", "x64"], status: "completed", conclusion: "cancelled" });
  await w.pass();
  w.now += 7_000;
  w.take(job);
  await w.pass();
  for (let i = 0; i < 3; i += 1) {
    await w.telemetry.sample(source);
    w.now += 15_000;
  }

  const busy = w.telemetry.overview(w.controller.status(), w.switches.preferred());
  assert.deepEqual(busy.counts, { queued: 0, running: 1, denied: 0 });
  const worker = busy.workers.find((x) => x.name === "oci-a");
  assert.deepEqual(worker.slots, { total: 1, used: 1, free: 0 });
  assert.equal(worker.load.load_1m, 0.5);

  job.status = "completed";
  job.conclusion = "success";
  job.completedAt = new Date(w.now).toISOString();
  await w.pass();
  assert.ok(w.hints.at(-1).includes(run.id), "an unfinished job's run is looked up again");
  const { job: record } = w.telemetry.one(job.id);
  assert.equal(record.worker, "oci-a");
  assert.equal(record.queue_seconds, 7);
  assert.equal(record.duration_seconds, 45);
  assert.equal(record.result, "success");
  assert.equal(record.samples.length, 2);
  assert.equal(record.usage.cpu_percent_avg, 50);
  assert.equal(record.usage.memory_bytes_max, 1000);

  const list = w.telemetry.list(10).jobs;
  assert.equal(list.length, 2);
  assert.match(list.find((j) => j.id !== job.id).denied_reason, /fork/);
  assert.equal("samples" in list[0], false);
  assert.doesNotMatch(JSON.stringify([list, record, busy]), /jit-secret|endpoint|fingerprint/);

  const again = new Telemetry(file, () => w.now);
  assert.deepEqual(again.one(job.id).job, record, "history survives a restart");
});

test("telemetry: an offline worker shows no stale numbers", async () => {
  const w = world(THREE);
  w.telemetry = new Telemetry(null, () => w.now);
  w.restart();
  await w.pass();
  await w.telemetry.sample({ status: () => w.controller.status(), hosts: w.hosts });
  w.down.add("contabo");
  await w.pass();
  const row = w.telemetry.overview(w.controller.status(), w.switches.preferred()).workers.find((x) => x.name === "contabo");
  assert.equal(row.online, false);
  assert.equal(row.load, null);
  assert.deepEqual(row.slots, { total: 1, used: null, free: 0 });
  assert.ok(row.last_seen_at);
});

test("a disabled worker gets no sandbox, and the others take its jobs", async () => {
  const w = world(THREE);
  w.switches.setEnabled("oci-a", false);
  for (let i = 0; i < 3; i += 1) w.queue();
  await w.pass();
  assert.deepEqual(w.on(), ["contabo", "oci-b"]);
  w.switches.setEnabled("oci-a", true);
  await w.pass();
  assert.deepEqual(w.on(), ["contabo", "oci-a", "oci-b"]);
});

test("disabling withdraws the idle runner and leaves the running job alone", async () => {
  const w = world([{ ...THREE[0], slots: 2 }, THREE[1]]);
  const job = w.queue();
  await w.pass();
  const busy = w.take(job);
  w.queue();
  w.switches.setPreferred("oci-a");
  await w.pass();
  assert.deepEqual(w.on(), ["oci-a", "oci-a"]);
  w.switches.setEnabled("oci-a", false);
  await w.pass();
  assert.deepEqual(w.on(), ["oci-a", "oci-b"], "the waiting job moved to oci-b");
  assert.ok(w.vms.has(busy.name));
  assert.equal(w.runners.size, 2);
  job.status = "completed";
  await w.pass();
  assert.deepEqual(w.on(), ["oci-b"]);
});

test("a runner that took a job just before the switch keeps it", async () => {
  const w = world([THREE[0]]);
  w.queue();
  await w.pass();
  const [vm] = [...w.vms.values()];
  w.runners.get(vm.runnerId).busy = true; // GitHub's job list does not show it yet.
  w.switches.setEnabled("oci-a", false);
  await w.pass();
  assert.ok(w.vms.has(vm.name));
});

for (const [step, hook] of [["before", "onReady"], ["after", "onJit"]]) {
  test(`disabling a worker during a create, ${step} registering, drops that sandbox`, async () => {
    const w = world(THREE);
    w.queue();
    w[hook] = async () => {
      w[hook] = null;
      w.switches.setEnabled("oci-a", false);
      if (hook === "onReady") await w.controller.kick();
    };
    await w.pass();
    assert.deepEqual(w.on(), ["oci-b"], "another worker takes the job");
    assert.equal(w.runners.size, 1, "no runner is left in GitHub");
    assert.equal(w.started.length, 1, "the dropped runner never started");
    assert.equal(w.controller.status()[0].backoffUntil, 0, "not counted as a failure");
  });
}

test("the preferred worker is first, unless it cannot take the job", async () => {
  const place = async (setup, labels) => {
    const w = world([{ ...THREE[0], slots: 3 }, THREE[1], THREE[2]]);
    w.switches.setPreferred("contabo");
    await setup?.(w);
    w.queue(labels && { labels });
    await w.pass();
    return w.on().at(-1);
  };
  assert.equal(await place(), "contabo", "although oci-a has more free slots");
  assert.equal(await place((w) => w.switches.setPreferred(null)), "oci-a");
  assert.equal(await place((w) => w.switches.setEnabled("contabo", false)), "oci-a");
  assert.equal(await place((w) => w.down.add("contabo")), "oci-a");
  assert.equal(await place(null, ["exebox", "arm64"]), "oci-a");
  assert.equal(
    await place((w) => {
      w.hosts.get("contabo").create = async () => { throw new Error("no image"); };
    }),
    "oci-a",
    "paused after a failed create",
  );
  const full = world(THREE);
  full.switches.setPreferred("contabo");
  full.queue();
  full.queue();
  await full.pass();
  assert.deepEqual(full.on(), ["contabo", "oci-a"], "full");
});

test("with every worker disabled, jobs wait and are not denied", async () => {
  const w = world(THREE);
  w.telemetry = new Telemetry(null, () => w.now);
  w.restart();
  for (const x of THREE) w.switches.setEnabled(x.name, false);
  w.queue();
  await w.pass();
  assert.equal(w.created, 0);
  const view = w.telemetry.overview(w.controller.status(), w.switches.preferred());
  assert.deepEqual(view.counts, { queued: 1, running: 0, denied: 0 });
  assert.deepEqual(view.workers.map((x) => x.enabled), [false, false, false]);
  w.switches.setEnabled("oci-b", true);
  await w.pass();
  assert.deepEqual(w.on(), ["oci-b"]);
});

test("a switch does not lift the fork rule", async () => {
  const w = world(THREE);
  w.switches.setPreferred("contabo");
  w.queue({ run: FORK });
  await w.pass();
  assert.equal(w.created, 0);
});

test("choices survive a restart, and removed workers are ignored", () => {
  const w = world(THREE);
  assert.equal(fs.existsSync(w.file), false, "nothing is written by default");
  w.switches.setEnabled("oci-a", false);
  w.switches.setPreferred("contabo");
  w.restart();
  assert.deepEqual(w.controller.status().map((x) => x.enabled), [false, true, true]);
  assert.equal(w.switches.preferred(), "contabo");
  w.restart(["oci-a", "oci-b"]);
  assert.equal(w.switches.preferred(), null);
  assert.equal(w.switches.has("contabo"), false);
  assert.deepEqual(fs.readdirSync(path.dirname(w.file)), ["s.json"], "no temp file is left");
});

test("a broken file disables every worker, and is kept", async () => {
  for (const text of ["{", "null", '{"version":2}', '{"version":1,"disabled":"x","preferred":null}']) {
    const w = world(THREE);
    fs.writeFileSync(w.file, text);
    w.restart();
    w.queue();
    await w.pass();
    assert.equal(w.created, 0);
    assert.ok(w.log.some((l) => /cannot use .* DISABLED/.test(l)));
    assert.equal(fs.readFileSync(w.file, "utf8"), text, "untouched until the user chooses");
    w.switches.setEnabled("oci-b", true);
    await w.pass();
    assert.deepEqual(w.on(), ["oci-b"]);
    const kept = fs.readdirSync(path.dirname(w.file)).find((f) => f.includes(".broken-"));
    assert.equal(fs.readFileSync(path.join(path.dirname(w.file), kept), "utf8"), text);
    w.restart();
    assert.deepEqual(w.controller.status().map((x) => x.enabled), [false, true, false]);
  }
});

test("a choice that cannot be saved is not applied", () => {
  const w = world(THREE);
  fs.rmSync(path.dirname(w.file), { recursive: true });
  assert.throws(() => w.switches.setEnabled("oci-a", false));
  assert.equal(w.switches.enabled("oci-a"), true);
});
