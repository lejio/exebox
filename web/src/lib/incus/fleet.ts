import { readFileSync } from "node:fs";

/** Names of UI-added (fleet) hosts — only these can be freed from the dashboard. */
export function loadFleetWorkerNames(): Set<string> {
  const filePath = process.env.INCUS_FLEET_FILE?.trim();
  if (!filePath) return new Set();
  let raw: string;
  try {
    raw = readFileSync(filePath, "utf8").trim();
  } catch {
    return new Set();
  }
  if (!raw) return new Set();
  try {
    const parsed = JSON.parse(raw) as { hosts?: unknown };
    if (!Array.isArray(parsed.hosts)) return new Set();
    const names = new Set<string>();
    for (const row of parsed.hosts) {
      if (!row || typeof row !== "object") continue;
      const h = row as Record<string, unknown>;
      const name = String(h.name ?? "");
      const role = String(h.role ?? "worker");
      if (name && role === "worker") names.add(name);
    }
    return names;
  } catch {
    return new Set();
  }
}
