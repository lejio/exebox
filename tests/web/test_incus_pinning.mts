/**
 * Incus server certificate pinning against a real TLS server (offline).
 * Uses a self-signed certificate, as Incus does.
 * Run: node --experimental-strip-types tests/web/test_incus_pinning.mts
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import net, { type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { requestIncus, requestIncusRaw } from "../../web/src/lib/incus/http.ts";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "exebox-pinning-"));

function selfSigned(name: string): { cert: Buffer; key: Buffer } {
  const cert = path.join(tmp, `${name}.crt`);
  const key = path.join(tmp, `${name}.key`);
  execFileSync(
    "openssl",
    ["req", "-x509", "-newkey", "rsa:2048", "-sha256", "-nodes", "-days", "1",
      "-subj", `/CN=${name}`, "-keyout", key, "-out", cert],
    { stdio: "pipe" },
  );
  return { cert: fs.readFileSync(cert), key: fs.readFileSync(key) };
}

const serverTls = selfSigned("incus-test");
const client = selfSigned("exebox-web");
const colonFingerprint = new X509Certificate(serverTls.cert).fingerprint256;
const right = colonFingerprint.replace(/:/g, "").toLowerCase();
const wrong = "0".repeat(64);

let requests = 0;
let connections = 0;
let decryptedBytes = 0;
const server = https.createServer(
  { ...serverTls, requestCert: true, rejectUnauthorized: false },
  (req, res) => {
    requests += 1;
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          type: "sync",
          status: "Success",
          status_code: 200,
          metadata: { body: Buffer.concat(chunks).toString("utf8") },
        }),
      );
    });
  },
);
server.on("secureConnection", (socket) => {
  connections += 1;
  socket.on("error", () => {});
  socket.on("data", (c: Buffer) => {
    decryptedBytes += c.length;
  });
});
server.on("tlsClientError", () => {});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const endpoint = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;

const silent = net.createServer((s) => {
  s.on("error", () => {});
});
await new Promise<void>((r) => silent.listen(0, "127.0.0.1", r));

const warnings: string[] = [];
const realWarn = console.warn;
console.warn = (...args: unknown[]) => {
  warnings.push(args.join(" "));
};

const secret = { config: { "cloud-init.user-data": "secret-user-data" } };
function post(name: string, fingerprint?: string) {
  return requestIncus<{ body: string }>(
    { name, endpoint, fingerprint },
    "/1.0/instances",
    client.cert,
    client.key,
    { method: "POST", body: secret },
  );
}

try {
  // Wrong pin: refused, and the server never receives a decrypted byte.
  const refused = await post("wrong", wrong);
  assert.deepEqual(refused, {
    ok: false,
    error: "Incus server fingerprint mismatch",
  });
  const refusedRaw = await requestIncusRaw(
    { name: "wrong", endpoint, fingerprint: wrong },
    "/1.0/instances/x/logs/y",
    client.cert,
    client.key,
  );
  assert.equal(refusedRaw.ok, false);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(requests, 0);
  assert.equal(decryptedBytes, 0);

  // Right pin: accepted, body delivered, connection reused.
  connections = 0;
  for (let i = 0; i < 2; i += 1) {
    const accepted = await post("right", right);
    assert.ok(accepted.ok);
    assert.deepEqual(JSON.parse(accepted.data.body), secret);
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.equal(connections, 1);
  assert.ok((await post("right", colonFingerprint)).ok);

  // A pooled connection for the right pin is not lent to a wrong one.
  assert.equal((await post("right", wrong)).ok, false);
  assert.equal(warnings.length, 0);

  // No pin: still accepted, with one warning per worker.
  assert.ok((await post("unpinned")).ok);
  assert.ok((await post("unpinned")).ok);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /unpinned has no fingerprint/);

  // A server that never finishes the handshake still times out.
  const started = Date.now();
  const stalled = await requestIncus(
    {
      name: "stalled",
      endpoint: `https://127.0.0.1:${(silent.address() as AddressInfo).port}`,
      fingerprint: right,
    },
    "/1.0",
    client.cert,
    client.key,
    { timeoutMs: 200 },
  );
  assert.deepEqual(stalled, { ok: false, error: "timeout" });
  assert.ok(Date.now() - started < 3_000);
} finally {
  console.warn = realWarn;
  server.closeAllConnections();
  server.close();
  silent.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log("OK tests/web/test_incus_pinning");
