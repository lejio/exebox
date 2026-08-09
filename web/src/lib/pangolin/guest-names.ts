/**
 * Pure helpers for guest HTTPS naming (no Pangolin API / fetch).
 * Safe for offline node --experimental-strip-types tests.
 */

export const RESERVED_GUEST_SUBDOMAINS = [
  "app",
  "agent",
  "api",
  "pangolin",
  "www",
  "docs",
] as const;

export function guestResourceName(alias: string): string {
  return `guest-${alias}`;
}

export function guestHttpsUrl(alias: string, domain: string): string {
  return `https://${alias}.${domain}`;
}

export function isReservedGuestSubdomain(alias: string): boolean {
  return (RESERVED_GUEST_SUBDOMAINS as readonly string[]).includes(
    alias.trim().toLowerCase(),
  );
}

export function baseDomain(): string {
  return (
    process.env.EXEBOX_BASE_DOMAIN?.trim() ||
    process.env.EXEBOX_DOMAIN?.trim() ||
    "exebox.dev"
  );
}

export function guestHttpPort(): number {
  const raw = process.env.EXEBOX_GUEST_HTTP_PORT?.trim();
  if (!raw) return 80;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 && n < 65536 ? Math.floor(n) : 80;
}
