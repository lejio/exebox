import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  chmodSync,
} from "node:fs";
import { dirname } from "node:path";

export type MailProviderId = "none" | "resend";

export type MailConfig = {
  provider: MailProviderId;
  apiKey?: string;
  from?: string;
  replyTo?: string;
};

export type MailConfigPublic = {
  provider: MailProviderId;
  from: string;
  replyTo: string;
  apiKeyConfigured: boolean;
  apiKeyLast4: string;
};

export const EMPTY_MAIL: MailConfig = { provider: "none" };

export function loadMailConfig(path: string): MailConfig {
  if (!existsSync(path)) return { ...EMPTY_MAIL };
  const raw = readFileSync(path, "utf8").trim();
  if (!raw) return { ...EMPTY_MAIL };
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== "object") {
    throw new Error(`Invalid mail config at ${path}`);
  }
  return normalizeMailConfig(parsed as Record<string, unknown>);
}

export function saveMailConfig(path: string, config: MailConfig): void {
  mkdirSync(dirname(path), { recursive: true });
  const payload = `${JSON.stringify(config, null, 2)}\n`;
  JSON.parse(payload);
  writeFileSync(path, payload, { mode: 0o600 });
  try {
    chmodSync(path, 0o600);
  } catch {
    /* ignore */
  }
}

export function normalizeMailConfig(
  row: Record<string, unknown>,
): MailConfig {
  const providerRaw = String(row.provider ?? "none").trim().toLowerCase();
  const provider: MailProviderId =
    providerRaw === "resend" ? "resend" : "none";
  const out: MailConfig = { provider };
  if (typeof row.apiKey === "string" && row.apiKey.trim()) {
    out.apiKey = row.apiKey.trim();
  }
  if (typeof row.from === "string" && row.from.trim()) {
    out.from = row.from.trim();
  }
  if (typeof row.replyTo === "string" && row.replyTo.trim()) {
    out.replyTo = row.replyTo.trim();
  }
  return out;
}

export function redactMailConfig(config: MailConfig): MailConfigPublic {
  const key = config.apiKey ?? "";
  return {
    provider: config.provider,
    from: config.from ?? "",
    replyTo: config.replyTo ?? "",
    apiKeyConfigured: Boolean(key),
    apiKeyLast4: key.length >= 4 ? key.slice(-4) : "",
  };
}

export type MailConfigPatch = {
  provider?: MailProviderId;
  apiKey?: string | null;
  from?: string | null;
  replyTo?: string | null;
};

export function applyMailConfigPatch(
  current: MailConfig,
  patch: MailConfigPatch,
): MailConfig {
  const next: MailConfig = { ...current };

  if (patch.provider !== undefined) {
    if (patch.provider !== "none" && patch.provider !== "resend") {
      throw new Error("provider must be none or resend");
    }
    next.provider = patch.provider;
  }

  if ("apiKey" in patch) {
    if (patch.apiKey === null || patch.apiKey === undefined) {
      delete next.apiKey;
    } else {
      const key = String(patch.apiKey).trim();
      if (!key) delete next.apiKey;
      else next.apiKey = key;
    }
  }

  if ("from" in patch) {
    if (patch.from === null || patch.from === undefined) {
      delete next.from;
    } else {
      const from = String(patch.from).trim();
      if (!from) delete next.from;
      else next.from = from;
    }
  }

  if ("replyTo" in patch) {
    if (patch.replyTo === null || patch.replyTo === undefined) {
      delete next.replyTo;
    } else {
      const replyTo = String(patch.replyTo).trim();
      if (!replyTo) delete next.replyTo;
      else next.replyTo = replyTo;
    }
  }

  if (next.provider === "none") {
    return { provider: "none", from: next.from, replyTo: next.replyTo };
  }

  if (next.provider === "resend") {
    if (!next.from) throw new Error("from is required when provider is resend");
    if (!next.apiKey) {
      throw new Error("apiKey is required when provider is resend");
    }
  }

  return next;
}
