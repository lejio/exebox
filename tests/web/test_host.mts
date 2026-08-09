#!/usr/bin/env node
// Offline unit tests for apex vs app host helpers (no live Next).
// Run: node --experimental-strip-types tests/web/test_host.mts

import assert from "node:assert/strict";

import {
  appHostname,
  baseDomainFromEnv,
  classifyHost,
  hostnameFromHostHeader,
  isDashboardPath,
} from "../../web/src/lib/host.ts";

{
  assert.equal(baseDomainFromEnv({}), "exebox.dev");
  assert.equal(
    baseDomainFromEnv({ EXEBOX_BASE_DOMAIN: "exebox.local" }),
    "exebox.local",
  );
  assert.equal(appHostname("exebox.dev"), "app.exebox.dev");
}

{
  assert.equal(hostnameFromHostHeader("exebox.dev"), "exebox.dev");
  assert.equal(hostnameFromHostHeader("EXEBOX.DEV:443"), "exebox.dev");
  assert.equal(hostnameFromHostHeader("localhost:3000"), "localhost");
  assert.equal(hostnameFromHostHeader("[::1]:3000"), "::1");
  assert.equal(hostnameFromHostHeader(null), "");
}

{
  assert.equal(classifyHost("exebox.dev", "exebox.dev"), "marketing");
  assert.equal(classifyHost("www.exebox.dev", "exebox.dev"), "marketing");
  assert.equal(classifyHost("app.exebox.dev", "exebox.dev"), "app");
  assert.equal(classifyHost("agent.exebox.dev", "exebox.dev"), "other");
  assert.equal(classifyHost("mybox.exebox.dev", "exebox.dev"), "other");
  assert.equal(classifyHost("localhost", "exebox.dev"), "other");
  assert.equal(classifyHost("exebox.local", "exebox.local"), "marketing");
  assert.equal(classifyHost("app.exebox.local", "exebox.local"), "app");
}

{
  assert.equal(isDashboardPath("/"), false);
  assert.equal(isDashboardPath("/machines"), true);
  assert.equal(isDashboardPath("/machines/foo"), true);
  assert.equal(isDashboardPath("/settings/mail"), true);
  assert.equal(isDashboardPath("/site"), false);
  assert.equal(isDashboardPath("/api/workers"), false);
}

console.log("OK tests/web/test_host");
