import { randomBytes } from "node:crypto";

/** Hub service subdomains — cannot be sandbox aliases. Keep in sync with guest-names.ts. */
const RESERVED_GUEST_SUBDOMAINS = [
  "app",
  "agent",
  "api",
  "pangolin",
  "www",
  "docs",
] as const;

function isReservedGuestSubdomain(name: string): boolean {
  return (RESERVED_GUEST_SUBDOMAINS as readonly string[]).includes(
    name.trim().toLowerCase(),
  );
}

/** Reserved prefixes for opaque Incus ids / warm stock (not user aliases). */
export function isReservedInstancePrefix(name: string): boolean {
  return (
    name.startsWith("warm-") ||
    name.startsWith("ebx-") ||
    name.startsWith("ebxtmp-")
  );
}

/** Opaque durable Incus instance id (`ebx-<8hex>`). */
export function newInstanceId(): string {
  return `ebx-${randomBytes(4).toString("hex")}`;
}

/** Ephemeral execute alias (`ebxtmp-<hex>`). */
export function newEphemeralAlias(): string {
  return `ebxtmp-${randomBytes(4).toString("hex")}`;
}

const ALIAS_RE = /^[a-z][a-z0-9-]{0,62}$/;

/** Validate a human sandbox alias (CLI-compatible). */
export function validateAlias(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return "name is required";
  if (isReservedInstancePrefix(trimmed)) {
    return `name must not start with reserved prefix (warm-/ebx-/ebxtmp-)`;
  }
  if (isReservedGuestSubdomain(trimmed)) {
    return `name '${trimmed}' is reserved for hub services (app/agent/api/pangolin/www/docs)`;
  }
  if (!ALIAS_RE.test(trimmed)) {
    return "name must be lowercase alphanumeric/hyphen, start with a letter, max 63 chars";
  }
  return null;
}
