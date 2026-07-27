import type { ExeboxDb } from "../db.js";

export type AuditEvent = {
  id: number;
  ts: number;
  kind: string;
  subject: string | null;
  payload: Record<string, unknown> | null;
};

export function appendEvent(
  db: ExeboxDb,
  kind: string,
  subject?: string | null,
  payload?: Record<string, unknown> | null,
): void {
  const k = kind.trim();
  if (!k) throw new Error("event kind is required");
  db.prepare(
    `INSERT INTO events (ts, kind, subject, payload) VALUES (?, ?, ?, ?)`,
  ).run(
    Date.now(),
    k,
    subject?.trim() || null,
    payload ? JSON.stringify(payload) : null,
  );
}

export function listEvents(
  db: ExeboxDb,
  opts: { limit?: number } = {},
): AuditEvent[] {
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 1000);
  const rows = db
    .prepare(
      `SELECT id, ts, kind, subject, payload
       FROM events
       ORDER BY ts DESC, id DESC
       LIMIT ?`,
    )
    .all(limit);
  return rows.map((row) => {
    let payload: Record<string, unknown> | null = null;
    if (typeof row.payload === "string" && row.payload) {
      try {
        const parsed = JSON.parse(row.payload) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          payload = parsed as Record<string, unknown>;
        }
      } catch {
        payload = null;
      }
    }
    return {
      id: Number(row.id),
      ts: Number(row.ts),
      kind: String(row.kind ?? ""),
      subject: typeof row.subject === "string" ? row.subject : null,
      payload,
    };
  });
}
