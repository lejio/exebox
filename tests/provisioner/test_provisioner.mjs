#!/usr/bin/env node
// Offline unit tests for provisioner fleet / workers-merge / registry (uses built dist/).
// Run: node tests/provisioner/test_provisioner.mjs

import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const dist = join(root, "provisioner/dist");

const { allocateProxyPort, appendHost, EMPTY_FLEET, fleetToInventoryYaml, loadFleet, removeHost, saveFleet } =
  await import(pathToFileURL(join(dist, "fleet.js")).href);
const { atomicWriteWorkersJson, mergeWorkersJson, readFingerprintFile, removeWorkerEntry } = await import(
  pathToFileURL(join(dist, "workers-merge.js")).href
);
const {
  applyWorkerSettingsPatch,
  clearWorkerSettings,
  loadWorkerSettings,
  saveWorkerSettings,
} = await import(pathToFileURL(join(dist, "worker-settings.js")).href);
const {
  createComputeGroup,
  deleteComputeGroup,
  loadComputeGroups,
  saveComputeGroups,
  updateComputeGroup,
} = await import(pathToFileURL(join(dist, "groups.js")).href);
const {
  applyMailConfigPatch,
  loadMailConfig,
  redactMailConfig,
  saveMailConfig,
} = await import(pathToFileURL(join(dist, "mail.js")).href);
const { loadConfig } = await import(pathToFileURL(join(dist, "config.js")).href);
const { buildRegistry, listProviders, getAdapter } = await import(
  pathToFileURL(join(dist, "providers/registry.js")).href
);

const dir = mkdtempSync(join(tmpdir(), "exebox-prov-"));

{
  const fleet = { ...EMPTY_FLEET, hosts: [] };
  const { port, next } = allocateProxyPort(fleet, {
    min: 9443,
    max: 9452,
    reserved: [9443, 9444, 9445],
  });
  assert.equal(port, 9446);
  assert.equal(next, 9447);
}

{
  let fleet = { ...EMPTY_FLEET, hosts: [], next_proxy_port: 9446 };
  const { port, next } = allocateProxyPort(fleet, {
    min: 9443,
    max: 9452,
    reserved: [9443, 9444, 9445],
  });
  fleet = appendHost(
    fleet,
    {
      name: "exebox-custom-1",
      ip: "203.0.113.10",
      role: "worker",
      arch: "amd64",
      machine_class: "vps",
      provider: "custom",
      provider_meta: {},
      proxy_port: port,
      ssh_user: "exebox",
    },
    next,
  );
  const path = join(dir, "hosts.json");
  saveFleet(path, fleet);
  const loaded = loadFleet(path);
  assert.equal(loaded.hosts.length, 1);
  assert.equal(loaded.hosts[0].proxy_port, 9446);
  assert.equal(loaded.next_proxy_port, 9447);
  const yaml = fleetToInventoryYaml(loaded);
  assert.match(yaml, /exebox-custom-1:/);
  assert.match(yaml, /incus_proxy_port: 9446/);
}

{
  const workersPath = join(dir, "workers.json");
  writeFileSync(
    workersPath,
    JSON.stringify([
      {
        name: "exebox-contabo",
        endpoint: "https://gerbil:9443",
        provider: "contabo",
        arch: "amd64",
      },
    ]),
  );
  const fleet = {
    hosts: [
      {
        name: "exebox-custom-1",
        ip: "203.0.113.10",
        role: "worker",
        arch: "amd64",
        machine_class: "vps",
        provider: "custom",
        provider_meta: {},
        proxy_port: 9446,
        ssh_user: "exebox",
      },
    ],
    next_proxy_port: 9447,
  };
  const merged = mergeWorkersJson({
    workersPath,
    fleet,
    endpointHost: "gerbil",
  });
  assert.equal(merged.length, 2);
  assert.ok(merged.some((w) => w.name === "exebox-contabo"));
  assert.ok(
    merged.some(
      (w) => w.name === "exebox-custom-1" && w.endpoint.endsWith(":9446"),
    ),
  );
  atomicWriteWorkersJson(workersPath, merged);
  const roundtrip = JSON.parse(readFileSync(workersPath, "utf8"));
  assert.equal(roundtrip.length, 2);

  // Fingerprint from the incus role is stored, then kept by later merges.
  const fp = "ab".repeat(32);
  const fpPath = join(dir, "job.fingerprint");
  assert.equal(readFingerprintFile(fpPath), undefined);
  writeFileSync(fpPath, "garbage\n");
  assert.equal(readFingerprintFile(fpPath), undefined);
  writeFileSync(fpPath, `${fp}\n`);
  assert.equal(readFingerprintFile(fpPath), fp);
  const opts = { workersPath, fleet, endpointHost: "gerbil" };
  atomicWriteWorkersJson(
    workersPath,
    mergeWorkersJson({ ...opts, fingerprints: { "exebox-custom-1": fp } }),
  );
  const again = mergeWorkersJson(opts);
  assert.equal(again.find((w) => w.name === "exebox-custom-1").fingerprint, fp);
  assert.equal(again.find((w) => w.name === "exebox-contabo").fingerprint, undefined);
}

{
  const cfg = {
    ...loadConfig(),
    providersDir: join(dir, "providers"),
    dryRun: true,
  };
  const adapters = buildRegistry(cfg);
  const ids = adapters.map((a) => a.id).sort();
  assert.deepEqual(ids, [
    "aws",
    "azure",
    "bare_metal",
    "contabo",
    "custom",
    "gcp",
    "oci",
  ]);
  const pub = listProviders(adapters);
  assert.equal(pub.find((p) => p.id === "custom")?.label, "Custom / SSH");
  assert.equal(pub.find((p) => p.id === "custom")?.capabilities.create, false);
  assert.equal(pub.find((p) => p.id === "contabo")?.capabilities.create, true);
  assert.equal(pub.find((p) => p.id === "contabo")?.credentialStatus, "missing");

  assert.throws(() => getAdapter(adapters, "hetzner"), /Unknown provider/);

  const custom = getAdapter(adapters, "custom");
  const resolved = await custom.createOrResolve(
    { ip: "203.0.113.20", machine_class: "dedicated" },
    { name: "exebox-x", role: "worker", arch: "amd64" },
  );
  assert.equal(resolved.ip, "203.0.113.20");
  assert.equal(resolved.machineClass, "dedicated");

  const bm = getAdapter(adapters, "bare_metal");
  const bmRes = await bm.createOrResolve(
    { ip: "203.0.113.21", bmc_host: "10.0.0.1" },
    { name: "exebox-bm", role: "worker", arch: "amd64" },
  );
  assert.equal(bmRes.machineClass, "bare_metal");
  assert.equal(bmRes.providerMeta?.bmc_host, "10.0.0.1");

  const contabo = getAdapter(adapters, "contabo");
  const dry = await contabo.createOrResolve(
    { product_id: "V8", region: "EU" },
    { name: "exebox-c2", role: "worker", arch: "amd64" },
  );
  assert.equal(dry.ip, "203.0.113.50");
}

{
  const settingsPath = join(dir, "worker-settings.json");
  saveWorkerSettings(settingsPath, { workers: {} });
  let file = loadWorkerSettings(settingsPath);
  file = applyWorkerSettingsPatch(file, "exebox-contabo", {
    label: "Contabo primary",
    notes: "spare box",
    enabled: false,
  });
  saveWorkerSettings(settingsPath, file);
  const loaded = loadWorkerSettings(settingsPath);
  assert.equal(loaded.workers["exebox-contabo"].label, "Contabo primary");
  assert.equal(loaded.workers["exebox-contabo"].notes, "spare box");
  assert.equal(loaded.workers["exebox-contabo"].enabled, false);

  file = applyWorkerSettingsPatch(loaded, "exebox-contabo", {
    label: null,
    enabled: true,
  });
  assert.equal(file.workers["exebox-contabo"].label, undefined);
  assert.equal(file.workers["exebox-contabo"].notes, "spare box");
  assert.equal(file.workers["exebox-contabo"].enabled, undefined);

  file = applyWorkerSettingsPatch(file, "exebox-contabo", { notes: null });
  assert.equal(file.workers["exebox-contabo"], undefined);

  file = applyWorkerSettingsPatch(
    { workers: {} },
    "exebox-contabo",
    { groupId: "grp_abc" },
  );
  assert.equal(file.workers["exebox-contabo"].groupId, "grp_abc");
  file = applyWorkerSettingsPatch(file, "exebox-contabo", { groupId: null });
  assert.equal(file.workers["exebox-contabo"], undefined);
}

{
  const groupsPath = join(dir, "compute-groups.json");
  saveComputeGroups(groupsPath, { groups: [] });
  let file = loadComputeGroups(groupsPath);
  const created = createComputeGroup(file, { name: "Production", notes: "prod" });
  file = created.file;
  assert.equal(file.groups.length, 1);
  assert.equal(created.group.name, "Production");
  assert.match(created.group.id, /^grp_/);
  saveComputeGroups(groupsPath, file);
  const loaded = loadComputeGroups(groupsPath);
  assert.equal(loaded.groups[0].notes, "prod");
  const updated = updateComputeGroup(loaded, created.group.id, {
    name: "Prod",
    notes: null,
  });
  assert.equal(updated.group.name, "Prod");
  assert.equal(updated.group.notes, undefined);
  const cleared = deleteComputeGroup(updated.file, created.group.id);
  assert.equal(cleared.groups.length, 0);
}

{
  const mailPath = join(dir, "mail.json");
  saveMailConfig(mailPath, { provider: "none" });
  let cfg = loadMailConfig(mailPath);
  assert.equal(cfg.provider, "none");
  cfg = applyMailConfigPatch(cfg, {
    provider: "resend",
    apiKey: "re_testkey1234",
    from: "ExeBox <noreply@exebox.dev>",
  });
  saveMailConfig(mailPath, cfg);
  const publicMail = redactMailConfig(loadMailConfig(mailPath));
  assert.equal(publicMail.provider, "resend");
  assert.equal(publicMail.apiKeyConfigured, true);
  assert.equal(publicMail.apiKeyLast4, "1234");
  assert.equal(publicMail.from, "ExeBox <noreply@exebox.dev>");
}

{
  let fleet = { ...EMPTY_FLEET, hosts: [], next_proxy_port: 9446 };
  const { port, next } = allocateProxyPort(fleet, {
    min: 9443,
    max: 9452,
    reserved: [9443, 9444, 9445],
  });
  fleet = appendHost(
    fleet,
    {
      name: "exebox-custom-rm",
      ip: "203.0.113.30",
      role: "worker",
      arch: "amd64",
      machine_class: "vps",
      provider: "custom",
      provider_meta: {},
      proxy_port: port,
      ssh_user: "exebox",
    },
    next,
  );
  const workersPath = join(dir, "workers-rm.json");
  atomicWriteWorkersJson(workersPath, [
    {
      name: "exebox-contabo",
      endpoint: "https://gerbil:9443",
      provider: "contabo",
      arch: "amd64",
    },
    {
      name: "exebox-custom-rm",
      endpoint: `https://gerbil:${port}`,
      provider: "custom",
      arch: "amd64",
    },
  ]);
  const settingsPath = join(dir, "settings-rm.json");
  saveWorkerSettings(settingsPath, {
    workers: { "exebox-custom-rm": { label: "bye" } },
  });

  assert.equal(removeHost(fleet, "missing"), null);
  const removal = removeHost(fleet, "exebox-custom-rm");
  assert.ok(removal);
  assert.equal(removal.removed.proxy_port, 9446);
  assert.equal(removal.fleet.hosts.length, 0);
  assert.equal(removeWorkerEntry(workersPath, "exebox-custom-rm"), true);
  assert.equal(removeWorkerEntry(workersPath, "exebox-custom-rm"), false);
  const left = JSON.parse(readFileSync(workersPath, "utf8"));
  assert.equal(left.length, 1);
  assert.equal(left[0].name, "exebox-contabo");
  const cleared = clearWorkerSettings(
    loadWorkerSettings(settingsPath),
    "exebox-custom-rm",
  );
  assert.equal(cleared.workers["exebox-custom-rm"], undefined);

  // Freed port is reusable
  const again = allocateProxyPort(removal.fleet, {
    min: 9443,
    max: 9452,
    reserved: [9443, 9444, 9445],
  });
  assert.equal(again.port, 9446);
}

{
  const { openDb } = await import(pathToFileURL(join(dist, "db.js")).href);
  const { saveGroupsToDb, loadGroupsFromDb } = await import(
    pathToFileURL(join(dist, "db/groups.js")).href
  );
  const { saveWorkerSettingsToDb, loadWorkerSettingsFromDb, clearGroupIdFromWorkers } =
    await import(pathToFileURL(join(dist, "db/worker-settings.js")).href);
  const { insertSamples, queryHistory, pruneOlderThan } = await import(
    pathToFileURL(join(dist, "db/metrics.js")).href
  );
  const { appendEvent, listEvents } = await import(
    pathToFileURL(join(dist, "db/events.js")).href
  );
  const { migrateJsonIfNeeded } = await import(
    pathToFileURL(join(dist, "migrate-json.js")).href
  );

  const dbPath = join(dir, "exebox.db");
  const db = openDb(dbPath);

  // Groups + worker settings round-trip
  let groups = createComputeGroup({ groups: [] }, { name: "DB Group", notes: "n" });
  saveGroupsToDb(db, groups.file);
  assert.equal(loadGroupsFromDb(db).groups[0].name, "DB Group");
  saveWorkerSettingsToDb(db, {
    workers: { "exebox-w1": { label: "W1", groupId: groups.group.id } },
  });
  assert.equal(loadWorkerSettingsFromDb(db).workers["exebox-w1"].groupId, groups.group.id);
  clearGroupIdFromWorkers(db, groups.group.id);
  assert.equal(loadWorkerSettingsFromDb(db).workers["exebox-w1"].groupId, undefined);

  // Metrics insert / history / prune
  const now = Date.now();
  const inserted = insertSamples(db, now, [
    { worker: "exebox-w1", ramRatio: 0.5, diskRatio: 0.25, envCount: 2 },
    { worker: "exebox-w2", ramRatio: 0.1, diskRatio: 0.9, envCount: 0 },
  ]);
  assert.equal(inserted, 2);
  insertSamples(db, now - 1000, [
    { worker: "exebox-w1", ramRatio: 0.4, diskRatio: 0.2, envCount: 1 },
  ]);
  const hist = queryHistory(db, { worker: "exebox-w1", from: now - 10_000, to: now + 1, limit: 10 });
  assert.equal(hist.length, 2);
  assert.equal(hist[0].ramRatio, 0.4);
  assert.equal(hist[1].ramRatio, 0.5);
  const perWorker = queryHistory(db, { from: now - 10_000, to: now + 1, limit: 1 });
  assert.equal(perWorker.filter((s) => s.worker === "exebox-w1").length, 1);
  assert.equal(perWorker.filter((s) => s.worker === "exebox-w2").length, 1);
  const pruned = pruneOlderThan(db, now - 500);
  assert.ok(pruned >= 1);

  // Events
  appendEvent(db, "group.create", groups.group.id, { name: "DB Group" });
  const events = listEvents(db, { limit: 10 });
  assert.ok(events.some((e) => e.kind === "group.create"));

  // Environments registry
  const {
    upsertEnvironment,
    listEnvironments,
    deleteEnvironment,
    reconcileEnvironments,
  } = await import(pathToFileURL(join(dist, "db/environments.js")).href);
  const env1 = upsertEnvironment(db, {
    name: "mybox",
    instanceId: "ebx-aabbccdd",
    worker: "exebox-w1",
    instanceType: "container",
  });
  assert.equal(env1.name, "mybox");
  assert.equal(env1.instanceId, "ebx-aabbccdd");
  assert.equal(env1.worker, "exebox-w1");
  upsertEnvironment(db, {
    name: "other",
    instanceId: "ebx-11223344",
    worker: "exebox-w2",
    instanceType: "virtual-machine",
  });
  assert.equal(listEnvironments(db).length, 2);
  const rec = reconcileEnvironments(db, {
    desired: [
      {
        name: "mybox",
        instanceId: "ebx-aabbccdd",
        worker: "exebox-w1",
        instanceType: "container",
      },
    ],
    scopeWorkers: ["exebox-w1"],
  });
  // Scoped to w1: drops nothing for w2; mybox already present → upserted 0, deleted 0
  assert.equal(listEnvironments(db).some((e) => e.name === "other"), true);
  assert.equal(listEnvironments(db).some((e) => e.name === "mybox"), true);
  assert.equal(rec.upserted, 0);
  // Full replace without scope removes other
  const full = reconcileEnvironments(db, {
    desired: [
      { name: "mybox", instanceId: "ebx-aabbccdd", worker: "exebox-w1" },
    ],
  });
  assert.equal(full.deleted, 1);
  assert.equal(listEnvironments(db).length, 1);
  // Scoped delete when warm gone from w1
  upsertEnvironment(db, {
    name: "gone",
    instanceId: "ebx-deadbeef",
    worker: "exebox-w1",
  });
  const scoped = reconcileEnvironments(db, {
    desired: [
      { name: "mybox", instanceId: "ebx-aabbccdd", worker: "exebox-w1" },
    ],
    scopeWorkers: ["exebox-w1"],
  });
  assert.equal(scoped.deleted, 1);
  assert.equal(deleteEnvironment(db, "mybox"), true);
  assert.equal(listEnvironments(db).length, 0);

  // JSON migration
  const migDir = join(dir, "migrate");
  mkdirSync(migDir, { recursive: true });
  const groupsJson = join(migDir, "compute-groups.json");
  const settingsJson = join(migDir, "worker-settings.json");
  saveComputeGroups(groupsJson, {
    groups: [{ id: "grp_mig", name: "Migrated", createdAt: new Date().toISOString() }],
  });
  saveWorkerSettings(settingsJson, {
    workers: { "exebox-mig": { label: "from-json" } },
  });
  const migDb = openDb(join(migDir, "mig.db"));
  const mig = migrateJsonIfNeeded(migDb, {
    computeGroupsPath: groupsJson,
    workerSettingsPath: settingsJson,
  });
  assert.equal(mig.groups, true);
  assert.equal(mig.workerSettings, true);
  assert.equal(loadGroupsFromDb(migDb).groups[0].id, "grp_mig");
  assert.equal(loadWorkerSettingsFromDb(migDb).workers["exebox-mig"].label, "from-json");
  assert.ok(!existsSync(groupsJson));
  assert.ok(existsSync(`${groupsJson}.migrated`));
  migDb.close();
  db.close();
}

rmSync(dir, { recursive: true, force: true });
console.log("ok provisioner unit tests");
