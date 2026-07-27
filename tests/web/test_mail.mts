#!/usr/bin/env node
// Offline unit tests for invite email template + mail redact helpers.
// Run: node --experimental-strip-types tests/web/test_mail.mts

import assert from "node:assert/strict";
import {
  inviteEmailHtml,
  inviteEmailSubject,
} from "../../web/src/lib/mail/invite-template.ts";

{
  assert.equal(inviteEmailSubject(), "You're invited to ExeBox");
  const { html, text } = inviteEmailHtml({
    inviteLink: "https://pangolin.exebox.dev/invite?token=abc&email=a%40b.com",
    expiresAt: Date.UTC(2026, 0, 1),
  });
  assert.match(html, /Accept invitation/);
  assert.match(html, /pangolin\.exebox\.dev\/invite/);
  assert.match(text, /You're invited to ExeBox/);
  assert.match(text, /pangolin\.exebox\.dev\/invite/);
}

console.log("OK tests/web/test_mail");
