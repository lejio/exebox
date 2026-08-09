#!/usr/bin/env node
// Offline unit tests for Agent API helpers (auth, names, pool, placement, exec, netalloc).
// Run: node --experimental-strip-types tests/web/test_agent_api.mts

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  extractBearerToken,
  loadAgentApiKeyHashes,
  verifyAgentApiKey,
} from "../../web/src/lib/agent/auth.ts";
import {
  execRequestBody,
  mapExecResult,
  parseExecBody,
} from "../../web/src/lib/agent/exec-body.ts";
import {
  isReservedInstancePrefix,
  validateAlias,
} from "../../web/src/lib/agent/names.ts";
import {
  allocateGuestIp,
  parseGatewayCidr,
} from "../../web/src/lib/agent/netalloc.ts";
import { AGENT_OPENAPI } from "../../web/src/lib/agent/openapi.ts";
import {
  instanceTypeFor,
  pickWorker,
  stockFromList,
} from "../../web/src/lib/agent/placement.ts";
import {
  claimWarmConfig,
  isWarmReady,
  warmReadyNames,
} from "../../web/src/lib/agent/pool.ts";
import {
  allowsWarmClaim,
  DEFAULT_LIMITS_MEMORY,
  parseLimitsMemory,
} from "../../web/src/lib/agent/memory.ts";
import type {
  IncusInstance,
  IncusWorkerConfig,
} from "../../web/src/lib/incus/types.ts";

{
  assert.equal(extractBearerToken("Bearer secret"), "secret");
  assert.equal(extractBearerToken("bearer secret"), "secret");
  assert.equal(extractBearerToken("Basic x"), null);
  assert.equal(extractBearerToken(null), null);
}

{
  const key = "test-agent-key";
  const hash = createHash("sha256").update(key, "utf8").digest("hex");
  const dir = mkdtempSync(join(tmpdir(), "exebox-agent-"));
  const file = join(dir, "keys");
  writeFileSync(file, `sha256:${hash}\n`, "utf8");

  const hashes = loadAgentApiKeyHashes({ envKeys: "", keysFile: file });
  assert.equal(hashes.length, 1);
  assert.equal(verifyAgentApiKey(key, hashes).ok, true);
  assert.equal(verifyAgentApiKey("wrong", hashes).ok, false);
  assert.equal(verifyAgentApiKey(null, hashes).status, 401);
  assert.equal(verifyAgentApiKey("x", []).status, 503);

  const fromEnv = loadAgentApiKeyHashes({
    envKeys: key,
    keysFile: join(dir, "missing"),
  });
  assert.equal(verifyAgentApiKey(key, fromEnv).ok, true);
}

{
  assert.equal(validateAlias("mybox"), null);
  assert.equal(validateAlias(""), "name is required");
  assert.match(validateAlias("ebx-deadbeef") ?? "", /reserved/);
  assert.match(validateAlias("warm-abc") ?? "", /reserved/);
  assert.match(validateAlias("ebxtmp-1") ?? "", /reserved/);
  assert.match(validateAlias("app") ?? "", /reserved/);
  assert.match(validateAlias("agent") ?? "", /reserved/);
  assert.match(validateAlias("MyBox") ?? "", /lowercase/);
  assert.equal(isReservedInstancePrefix("ebx-aaaa"), true);
  assert.equal(isReservedInstancePrefix("ok"), false);
}

{
  const warm: IncusInstance = {
    name: "ebx-abcd1234",
    config: {
      "user.exebox.pool": "warm",
      "user.exebox.state": "ready",
    },
  };
  const warming: IncusInstance = {
    name: "ebx-warming",
    config: {
      "user.exebox.pool": "warming",
      "user.exebox.state": "ready",
    },
  };
  assert.equal(isWarmReady(warm), true);
  assert.equal(isWarmReady(warming), false);
  assert.deepEqual(warmReadyNames([warm, warming]), ["ebx-abcd1234"]);

  const patch = claimWarmConfig({
    alias: "demo",
    hostname: "demo.exebox.dev",
    instanceType: "container",
  });
  assert.equal(patch["user.exebox.pool"], "assigned");
  assert.equal(patch["user.exebox.name"], "demo");
  assert.equal(patch["user.exebox.state"], "ready");
}

{
  const kvmWorker: IncusWorkerConfig = {
    name: "w-kvm",
    endpoint: "https://example:9443",
    kvm: true,
    arch: "amd64",
  };
  const armWorker: IncusWorkerConfig = {
    name: "w-arm",
    endpoint: "https://example:9444",
    kvm: false,
    arch: "arm64",
  };
  assert.equal(instanceTypeFor(kvmWorker), "virtual-machine");
  assert.equal(instanceTypeFor(armWorker), "container");
  assert.equal(instanceTypeFor(kvmWorker, "container"), "container");

  const warmInst: IncusInstance = {
    name: "ebx-warm1",
    config: { "user.exebox.pool": "warm", "user.exebox.state": "ready" },
  };
  const stocks = [
    stockFromList(armWorker, [], true),
    stockFromList(kvmWorker, [warmInst], true),
  ];
  const picked = pickWorker(stocks);
  assert.equal(picked?.worker.name, "w-kvm");
  assert.equal(pickWorker(stocks, { skipWarm: true })?.worker.name, "w-kvm");
  assert.equal(pickWorker(stocks, { pin: "w-arm" })?.worker.name, "w-arm");
}

{
  const parsed = parseExecBody({ command: ["echo", "hi"], timeout_sec: 30 });
  assert.ok(!("error" in parsed));
  if (!("error" in parsed)) {
    assert.deepEqual(parsed.command, ["echo", "hi"]);
    assert.equal(parsed.timeout_sec, 30);
  }
  assert.match(
    (parseExecBody({ command: [] }) as { error: string }).error,
    /command/,
  );
  const body = execRequestBody(["true"]);
  assert.equal(body["record-output"], true);
  assert.equal(body["wait-for-websocket"], false);
  const mapped = mapExecResult({ return: 7, metadata: { return: 7 } }, "out", "err");
  assert.equal(mapped.exit_code, 7);
  assert.equal(mapped.stdout, "out");
  assert.equal(mapped.stderr, "err");
}

{
  const { gateway, prefix } = parseGatewayCidr("10.77.195.1/24");
  assert.equal(gateway, "10.77.195.1");
  assert.equal(prefix, 24);
  const ip = allocateGuestIp("10.77.195.1/24", "test", new Set());
  assert.match(ip, /^10\.77\.195\.\d+$/);
  assert.notEqual(ip, "10.77.195.1");
}

{
  const def = parseLimitsMemory(undefined);
  assert.equal(def.ok, true);
  if (def.ok) assert.equal(def.value, DEFAULT_LIMITS_MEMORY);
  const two = parseLimitsMemory(2);
  assert.equal(two.ok, true);
  if (two.ok) assert.equal(two.value, "2GiB");
  const four = parseLimitsMemory("4GiB");
  assert.equal(four.ok, true);
  if (four.ok) assert.equal(four.value, "4GiB");
  assert.equal(parseLimitsMemory(8).ok, false);
  assert.equal(allowsWarmClaim("1GiB"), true);
  assert.equal(allowsWarmClaim("2GiB"), false);
  assert.equal(allowsWarmClaim("4GiB"), false);
}

{
  assert.equal(AGENT_OPENAPI.openapi, "3.0.3");
  assert.ok(AGENT_OPENAPI.paths["/sandboxes"]);
  assert.ok(AGENT_OPENAPI.paths["/exec"]);
  assert.ok(AGENT_OPENAPI.paths["/openapi.json"]);
  const createProps =
    AGENT_OPENAPI.paths["/sandboxes"].post.requestBody.content["application/json"]
      .schema.properties;
  assert.ok("memory" in createProps, "OpenAPI create body includes memory");
}

console.log("OK tests/web/test_agent_api");
