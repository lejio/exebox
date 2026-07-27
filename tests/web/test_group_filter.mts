#!/usr/bin/env node
// Offline unit tests for group filter helpers.
// Run: node --experimental-strip-types tests/web/test_group_filter.mts

import assert from "node:assert/strict";
import {
  filterEnvironmentsByGroup,
  filterWorkersByGroup,
} from "../../web/src/lib/groups/filter.ts";
import type {
  EnvironmentSnapshot,
  WorkerSnapshot,
} from "../../web/src/lib/incus/types.ts";

function worker(
  name: string,
  groupId?: string,
): WorkerSnapshot {
  return {
    name,
    label: name,
    enabled: true,
    removable: false,
    provider: "custom",
    arch: "amd64",
    online: true,
    endpoint: "https://example:9443",
    instanceCount: 0,
    runningCount: 0,
    groupId,
  };
}

const workers = [
  worker("a", "grp_1"),
  worker("b", "grp_2"),
  worker("c"),
];

{
  assert.equal(filterWorkersByGroup(workers, "all").length, 3);
  assert.equal(filterWorkersByGroup(workers, "ungrouped").length, 1);
  assert.equal(filterWorkersByGroup(workers, "ungrouped")[0].name, "c");
  assert.equal(filterWorkersByGroup(workers, "grp_1").length, 1);
  assert.equal(filterWorkersByGroup(workers, "grp_1")[0].name, "a");
}

{
  const envs: EnvironmentSnapshot[] = [
    {
      name: "e1",
      worker: "a",
      type: "container",
      status: "Running",
    },
    {
      name: "e2",
      worker: "c",
      type: "container",
      status: "Running",
    },
  ];
  assert.equal(filterEnvironmentsByGroup(envs, workers, "all").length, 2);
  assert.equal(filterEnvironmentsByGroup(envs, workers, "grp_1").length, 1);
  assert.equal(
    filterEnvironmentsByGroup(envs, workers, "ungrouped")[0].name,
    "e2",
  );
}

console.log("OK tests/web/test_group_filter");
