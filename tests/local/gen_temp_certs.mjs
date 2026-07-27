#!/usr/bin/env node
/** Tiny openssl helpers for mock-incus offline tests. */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

function openssl(...args) {
  execFileSync("openssl", args, { stdio: "pipe" });
}

export function createCA(dir) {
  const key = path.join(dir, "ca.key");
  const cert = path.join(dir, "ca.crt");
  openssl("genrsa", "-out", key, "2048");
  openssl(
    "req",
    "-x509",
    "-new",
    "-nodes",
    "-key",
    key,
    "-sha256",
    "-days",
    "1",
    "-subj",
    "/CN=exebox-test-ca",
    "-out",
    cert,
  );
  return { key, cert };
}

export function createCert(dir, name, { cn, sans, ca, client = false }) {
  const key = path.join(dir, `${name}.key`);
  const csr = path.join(dir, `${name}.csr`);
  const cert = path.join(dir, `${name}.crt`);
  const ext = path.join(dir, `${name}.ext`);
  openssl("genrsa", "-out", key, "2048");
  openssl("req", "-new", "-key", key, "-subj", `/CN=${cn}`, "-out", csr);
  const eku = client ? "clientAuth" : "serverAuth";
  const sanLine = sans.length ? `subjectAltName=${sans.join(",")}\n` : "";
  fs.writeFileSync(
    ext,
    `basicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=${eku}\n${sanLine}`,
  );
  openssl(
    "x509",
    "-req",
    "-in",
    csr,
    "-CA",
    ca.cert,
    "-CAkey",
    ca.key,
    "-CAcreateserial",
    "-out",
    cert,
    "-days",
    "1",
    "-sha256",
    "-extfile",
    ext,
  );
  return { key, cert };
}
