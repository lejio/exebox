/**
 * Host classification for apex marketing vs app dashboard.
 * Pure helpers — safe for offline node --experimental-strip-types tests.
 */

export function baseDomainFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): string {
  return (
    env.EXEBOX_BASE_DOMAIN?.trim() ||
    env.EXEBOX_DOMAIN?.trim() ||
    "exebox.dev"
  );
}

export function appHostname(base: string): string {
  return `app.${base}`;
}

/** Strip port from a Host header value. */
export function hostnameFromHostHeader(host: string | null): string {
  if (!host) return "";
  const trimmed = host.trim().toLowerCase();
  if (!trimmed) return "";
  // IPv6 [::1]:port
  if (trimmed.startsWith("[")) {
    const end = trimmed.indexOf("]");
    if (end > 0) return trimmed.slice(1, end);
  }
  const colon = trimmed.lastIndexOf(":");
  if (colon > 0 && trimmed.includes(".") && /^\d+$/.test(trimmed.slice(colon + 1))) {
    return trimmed.slice(0, colon);
  }
  // bare hostname:port without dots (localhost:3000)
  if (colon > 0 && /^\d+$/.test(trimmed.slice(colon + 1))) {
    return trimmed.slice(0, colon);
  }
  return trimmed;
}

export type HostKind = "marketing" | "app" | "other";

/**
 * Classify request host relative to the configured base domain.
 * Apex + www → marketing; app.<base> → dashboard; everything else → other
 * (agent, guest sandboxes, localhost without rewrite, etc.).
 */
export function classifyHost(
  hostname: string,
  base: string = baseDomainFromEnv(),
): HostKind {
  const host = hostname.trim().toLowerCase();
  const b = base.trim().toLowerCase();
  if (!host || !b) return "other";
  if (host === `app.${b}`) return "app";
  if (host === b || host === `www.${b}`) return "marketing";
  return "other";
}

/** Dashboard paths that should bounce from apex → app.<base>. */
export const DASHBOARD_PATH_PREFIXES = [
  "/machines",
  "/environments",
  "/groups",
  "/members",
  "/activity",
  "/settings",
] as const;

export function isDashboardPath(pathname: string): boolean {
  if (pathname === "/") return false;
  return DASHBOARD_PATH_PREFIXES.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`),
  );
}
