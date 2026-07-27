#!/usr/bin/env node
// Offline unit tests for web/src/lib/incus/map.ts (no live Incus).
// Run: node --experimental-strip-types tests/web/test_incus_map.mts

import assert from "node:assert/strict";
import {
  diskFromPoolResources,
  diskFromPools,
  filterEnvironmentsByRegistry,
  formatBytes,
  formatPercent,
  formatUptime,
  isAssignableEnvironment,
  mapEnvironment,
  mapWorkerSnapshot,
  memoryStat,
  poolTotals,
  preferredPoolName,
} from "../../web/src/lib/incus/map.ts";
import type {
  IncusWorkerConfig,
  WorkerSnapshot,
} from "../../web/src/lib/incus/types.ts";

const worker: IncusWorkerConfig = {
  name: "exebox-contabo",
  endpoint: "https://203.0.113.10:9443",
  provider: "contabo",
  arch: "amd64",
};

{
  const m = memoryStat(512, 1024);
  assert.equal(m?.usedRatio, 0.5);
  assert.equal(memoryStat(undefined, 1024), undefined);
  assert.equal(memoryStat(10, 0), undefined);
}

{
  const disk = diskFromPools([
    { name: "other", driver: "dir", space: { used: 1, total: 10 } },
    { name: "default", driver: "dir", space: { used: 50, total: 100 } },
  ]);
  assert.equal(disk?.pool, "default");
  assert.equal(disk?.usedRatio, 0.5);
}

{
  const fromResources = diskFromPoolResources("default", {
    space: { used: 25, total: 100 },
  });
  assert.equal(fromResources?.pool, "default");
  assert.equal(fromResources?.usedRatio, 0.25);
  assert.equal(diskFromPoolResources("default", undefined), undefined);
  assert.equal(
    diskFromPoolResources("default", { space: { used: 1, total: 0 } }),
    undefined,
  );
}

{
  assert.equal(preferredPoolName(undefined), "default");
  assert.equal(
    preferredPoolName([{ name: "other", driver: "dir" }]),
    "other",
  );
  assert.equal(
    preferredPoolName([
      { name: "other", driver: "dir" },
      { name: "default", driver: "dir" },
    ]),
    "default",
  );
}

{
  // Prefer /storage-pools/{name}/resources over embedded pool.space
  const snap = mapWorkerSnapshot({
    worker,
    online: true,
    resources: { memory: { used: 4e9, total: 8e9 }, cpu: { total: 6 } },
    pools: [{ name: "default", driver: "dir" }],
    poolName: "default",
    poolResources: { space: { used: 40, total: 100 } },
    instances: [
      { name: "a", status: "Running" },
      { name: "b", status: "Stopped" },
    ],
  });
  assert.equal(snap.online, true);
  assert.equal(snap.runningCount, 1);
  assert.equal(snap.instanceCount, 2);
  assert.equal(snap.cpuCount, 6);
  assert.equal(snap.memory?.usedRatio, 0.5);
  assert.equal(snap.disk?.usedRatio, 0.4);
  assert.equal(snap.disk?.pool, "default");
}

{
  // Fallback to embedded pool.space when resources missing
  const snap = mapWorkerSnapshot({
    worker,
    online: true,
    pools: [{ name: "default", driver: "dir", space: { used: 20, total: 100 } }],
  });
  assert.equal(snap.disk?.usedRatio, 0.2);
}

{
  const startedAt = "2026-07-26T10:00:00.000Z";
  const env = mapEnvironment({
    worker: "exebox-contabo",
    instance: {
      name: "sandbox-1",
      type: "container",
      status: "Running",
      config: {
        "user.exebox.pool": "assigned",
        "user.exebox.name": "sandbox-1",
      },
    },
    state: {
      status: "Running",
      memory: { usage: 100, total: 200 },
      started_at: startedAt,
    },
  });
  assert.ok(env);
  assert.equal(env?.name, "sandbox-1");
  assert.equal(env?.instanceId, "sandbox-1");
  assert.equal(env?.startedAt, startedAt);
  assert.equal(
    formatUptime(env?.startedAt, Date.parse("2026-07-26T12:15:00.000Z")),
    "2h 15m",
  );

  const aliased = mapEnvironment({
    worker: "exebox-contabo",
    instance: {
      name: "ebx-aabbccdd",
      type: "virtual-machine",
      status: "Running",
      config: {
        "user.exebox.pool": "assigned",
        "user.exebox.name": "mybox",
      },
    },
    state: { status: "Running" },
  });
  assert.ok(aliased);
  assert.equal(aliased?.name, "mybox");
  assert.equal(aliased?.instanceId, "ebx-aabbccdd");

  const stopped = mapEnvironment({
    worker: "exebox-contabo",
    instance: { name: "x", status: "Stopped" },
  });
  assert.equal(stopped, null);

  const warm = mapEnvironment({
    worker: "exebox-contabo",
    instance: {
      name: "warm-abcd1234",
      status: "Running",
      config: { "user.exebox.pool": "warm", "user.exebox.state": "ready" },
    },
    state: { status: "Running" },
  });
  assert.equal(warm, null);

  const warmExpanded = mapEnvironment({
    worker: "exebox-contabo",
    instance: {
      name: "warm-ffff0000",
      status: "Running",
      expanded_config: { "user.exebox.pool": "warm" },
    },
    state: { status: "Running" },
  });
  assert.equal(warmExpanded, null);

  const warming = mapEnvironment({
    worker: "exebox-contabo",
    instance: {
      name: "warm-11112222",
      status: "Running",
      config: { "user.exebox.pool": "warming" },
    },
    state: { status: "Running" },
  });
  assert.equal(warming, null);

  assert.equal(
    isAssignableEnvironment({
      name: "ebx-deadbeef",
      config: { "user.exebox.pool": "assigned", "user.exebox.name": "mybox" },
    }),
    true,
  );
  assert.equal(
    isAssignableEnvironment({
      name: "warm-still-stock",
      config: { "user.exebox.pool": "warm", "user.exebox.state": "ready" },
    }),
    false,
  );
  assert.equal(
    isAssignableEnvironment({ name: "plain", status: "Running" }),
    false,
  );

  const filtered = filterEnvironmentsByRegistry(
    [
      {
        name: "mybox",
        instanceId: "ebx-aabbccdd",
        worker: "exebox-contabo",
        type: "container",
        status: "Running",
      },
      {
        name: "other",
        instanceId: "ebx-11223344",
        worker: "exebox-contabo",
        type: "container",
        status: "Running",
      },
    ],
    [{ name: "mybox", instanceId: "ebx-aabbccdd" }],
  );
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0]?.name, "mybox");
  assert.equal(filtered[0]?.instanceId, "ebx-aabbccdd");
  assert.equal(filterEnvironmentsByRegistry(filtered, []).length, 0);

  assert.equal(formatUptime(undefined), "—");
  assert.equal(formatUptime("not-a-date"), "—");
  assert.equal(
    formatUptime("2026-07-26T10:00:00.000Z", Date.parse("2026-07-26T10:00:45.000Z")),
    "45s",
  );
  assert.equal(
    formatUptime("2026-07-20T10:00:00.000Z", Date.parse("2026-07-26T14:00:00.000Z")),
    "6d 4h",
  );
}

{
  assert.match(formatBytes(1024), /KiB/);
  assert.equal(formatPercent(0.42), "42%");
  assert.equal(formatPercent(undefined), "—");
}

{
  const workers: WorkerSnapshot[] = [
    {
      name: "a",
      label: "a",
      enabled: true,
      removable: false,
      provider: "contabo",
      arch: "amd64",
      online: true,
      endpoint: "https://a",
      cpuCount: 4,
      memory: { usedBytes: 1e9, totalBytes: 8e9, usedRatio: 0.125 },
      disk: { usedBytes: 10e9, totalBytes: 100e9, usedRatio: 0.1, pool: "default" },
      instanceCount: 1,
      runningCount: 1,
    },
    {
      name: "b",
      label: "b",
      enabled: true,
      removable: true,
      provider: "oci",
      arch: "arm64",
      online: false,
      endpoint: "https://b",
      cpuCount: 2,
      memory: { usedBytes: 2e9, totalBytes: 4e9, usedRatio: 0.5 },
      instanceCount: 0,
      runningCount: 0,
    },
  ];
  const t = poolTotals(workers);
  assert.equal(t.cpuCount, 6);
  assert.equal(t.memoryUsedBytes, 3e9);
  assert.equal(t.memoryTotalBytes, 12e9);
  assert.equal(t.diskUsedBytes, 10e9);
  assert.equal(t.diskTotalBytes, 100e9);
  assert.equal(poolTotals([]).cpuCount, 0);

  const paused: WorkerSnapshot[] = [
    { ...workers[0], enabled: false },
    workers[1],
  ];
  const tp = poolTotals(paused);
  assert.equal(tp.cpuCount, 2);
  assert.equal(tp.memoryUsedBytes, 2e9);
}

{
  const labeled = mapWorkerSnapshot({
    worker: {
      ...worker,
      label: "Contabo primary",
      notes: "spare",
      enabled: true,
      removable: true,
    },
    online: true,
  });
  assert.equal(labeled.label, "Contabo primary");
  assert.equal(labeled.notes, "spare");
  assert.equal(labeled.enabled, true);
  assert.equal(labeled.removable, true);
  assert.equal(labeled.name, "exebox-contabo");
}

console.log("OK tests/web/test_incus_map");
