#!/usr/bin/env node
// Offline unit tests for web/src/lib/arch.ts
import assert from "node:assert/strict";
import { ARCH_OPTIONS, formatArchLabel } from "../../web/src/lib/arch.ts";

assert.equal(ARCH_OPTIONS.length, 2);
assert.equal(ARCH_OPTIONS[0].value, "amd64");
assert.equal(ARCH_OPTIONS[1].value, "arm64");
assert.equal(ARCH_OPTIONS[0].label, "x86");
assert.equal(ARCH_OPTIONS[1].label, "ARM");

assert.equal(formatArchLabel("amd64"), "x86");
assert.equal(formatArchLabel("arm64"), "ARM");
assert.equal(formatArchLabel("unknown"), "unknown");
assert.equal(formatArchLabel(undefined), "unknown");

console.log("OK tests/web/test_arch");
