import { createHash, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

export type AgentAuthResult =
  | { ok: true }
  | { ok: false; status: 401 | 503; error: string };

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function safeEqualHex(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/** Load accepted key hashes (lowercase hex, no `sha256:` prefix). */
export function loadAgentApiKeyHashes(opts?: {
  envKeys?: string;
  keysFile?: string;
}): string[] {
  const hashes = new Set<string>();

  const envRaw =
    opts?.envKeys ?? process.env.EXEBOX_AGENT_API_KEYS?.trim() ?? "";
  if (envRaw) {
    for (const part of envRaw.split(",")) {
      const key = part.trim();
      if (!key) continue;
      hashes.add(sha256Hex(key));
    }
  }

  const filePath =
    opts?.keysFile ??
    process.env.EXEBOX_AGENT_API_KEYS_FILE?.trim() ??
    "/etc/exebox/agent-api-keys";
  if (existsSync(filePath)) {
    const text = readFileSync(filePath, "utf8");
    for (const line of text.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const m = /^sha256:([0-9a-fA-F]{64})$/.exec(trimmed);
      if (m?.[1]) {
        hashes.add(m[1].toLowerCase());
        continue;
      }
      // Plaintext line (local/dev convenience) — hash it.
      hashes.add(sha256Hex(trimmed));
    }
  }

  return [...hashes];
}

export function extractBearerToken(
  authorization: string | null | undefined,
): string | null {
  if (!authorization) return null;
  const m = /^Bearer\s+(\S+)$/i.exec(authorization.trim());
  return m?.[1] ?? null;
}

export function verifyAgentApiKey(
  token: string | null,
  hashes: string[],
): AgentAuthResult {
  if (hashes.length === 0) {
    return {
      ok: false,
      status: 503,
      error: "Agent API keys are not configured",
    };
  }
  if (!token) {
    return {
      ok: false,
      status: 401,
      error: "Missing or invalid Authorization Bearer token",
    };
  }
  const got = sha256Hex(token);
  for (const expected of hashes) {
    if (safeEqualHex(got, expected)) {
      return { ok: true };
    }
  }
  return { ok: false, status: 401, error: "Invalid API key" };
}

/** Authenticate an Agent API request. */
export function requireAgentApiKey(request: Request): AgentAuthResult {
  const token = extractBearerToken(request.headers.get("authorization"));
  const hashes = loadAgentApiKeyHashes();
  return verifyAgentApiKey(token, hashes);
}

export function agentAuthResponse(result: AgentAuthResult): Response | null {
  if (result.ok) return null;
  return Response.json({ error: result.error }, { status: result.status });
}
