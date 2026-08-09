/** Allowed Incus `limits.memory` values for sandboxes (warm stock is always 1GiB). */

export const DEFAULT_LIMITS_MEMORY = "1GiB";
export const ALLOWED_LIMITS_MEMORY = ["1GiB", "2GiB", "4GiB"] as const;
export type LimitsMemory = (typeof ALLOWED_LIMITS_MEMORY)[number];

/** Parse CLI/API memory into Incus `limits.memory` (`1GiB` / `2GiB` / `4GiB`). */
export function parseLimitsMemory(
  raw: unknown,
): { ok: true; value: LimitsMemory } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === "") {
    return { ok: true, value: DEFAULT_LIMITS_MEMORY };
  }
  if (typeof raw === "number") {
    if (!Number.isInteger(raw) || (raw !== 1 && raw !== 2 && raw !== 4)) {
      return {
        ok: false,
        error: "memory must be 1, 2, or 4 (GiB)",
      };
    }
    return { ok: true, value: `${raw}GiB` as LimitsMemory };
  }
  if (typeof raw !== "string") {
    return { ok: false, error: "memory must be a number or string" };
  }
  const s = raw.trim().toLowerCase();
  const map: Record<string, LimitsMemory> = {
    "1": "1GiB",
    "1g": "1GiB",
    "1gb": "1GiB",
    "1gib": "1GiB",
    "2": "2GiB",
    "2g": "2GiB",
    "2gb": "2GiB",
    "2gib": "2GiB",
    "4": "4GiB",
    "4g": "4GiB",
    "4gb": "4GiB",
    "4gib": "4GiB",
  };
  const value = map[s];
  if (!value) {
    return {
      ok: false,
      error: "memory must be 1, 2, or 4 (or 1GiB, 2GiB, 4GiB)",
    };
  }
  return { ok: true, value };
}

/** Warm stock is always 1GiB — only claim when the requested size matches. */
export function allowsWarmClaim(limitsMemory: string): boolean {
  return limitsMemory === DEFAULT_LIMITS_MEMORY;
}
