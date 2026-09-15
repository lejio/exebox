#!/usr/bin/env node
// Offline unit tests for guest HTTPS helpers (no live Pangolin).
// Run: node --experimental-strip-types tests/web/test_guest_https.mts

import assert from "node:assert/strict";

import {
  baseDomain,
  guestHttpPort,
  guestHttpsUrl,
  guestResourceName,
  isReservedGuestSubdomain,
  RESERVED_GUEST_SUBDOMAINS,
} from "../../web/src/lib/pangolin/guest-names.ts";
import { validateAlias } from "../../web/src/lib/agent/names.ts";

{
  assert.equal(guestResourceName("mybox"), "guest-mybox");
  assert.equal(guestHttpsUrl("mybox", "exebox.dev"), "https://mybox.exebox.dev");
  assert.equal(baseDomain(), "exebox.dev");
  assert.equal(guestHttpPort(), 80);
}

{
  for (const name of RESERVED_GUEST_SUBDOMAINS) {
    assert.equal(isReservedGuestSubdomain(name), true, name);
    assert.match(validateAlias(name) ?? "", /reserved/, name);
  }
  assert.equal(isReservedGuestSubdomain("mybox"), false);
  assert.equal(validateAlias("mybox"), null);
  assert.equal(isReservedGuestSubdomain("docs"), false);
  assert.equal(validateAlias("docs"), null);
}

console.log("OK tests/web/test_guest_https");
