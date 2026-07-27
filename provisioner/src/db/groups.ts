import type { ExeboxDb } from "../db.js";
import type { ComputeGroup, ComputeGroupsFile } from "../groups.js";

export function loadGroupsFromDb(db: ExeboxDb): ComputeGroupsFile {
  const rows = db
    .prepare(
      `SELECT id, name, notes, created_at AS createdAt
       FROM compute_groups
       ORDER BY created_at ASC, name ASC`,
    )
    .all();
  const groups: ComputeGroup[] = [];
  for (const row of rows) {
    const id = typeof row.id === "string" ? row.id : "";
    const name = typeof row.name === "string" ? row.name : "";
    if (!id || !name) continue;
    const g: ComputeGroup = {
      id,
      name,
      createdAt:
        typeof row.createdAt === "string" && row.createdAt
          ? row.createdAt
          : new Date(0).toISOString(),
    };
    if (typeof row.notes === "string" && row.notes.trim()) {
      g.notes = row.notes.trim();
    }
    groups.push(g);
  }
  return { groups };
}

export function saveGroupsToDb(db: ExeboxDb, file: ComputeGroupsFile): void {
  db.exec("BEGIN");
  try {
    db.prepare("DELETE FROM compute_groups").run();
    const insert = db.prepare(
      `INSERT INTO compute_groups (id, name, notes, created_at)
       VALUES (?, ?, ?, ?)`,
    );
    for (const g of file.groups) {
      insert.run(g.id, g.name, g.notes ?? null, g.createdAt);
    }
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

export function countGroups(db: ExeboxDb): number {
  const row = db.prepare("SELECT COUNT(*) AS n FROM compute_groups").get();
  return typeof row?.n === "number" ? row.n : Number(row?.n ?? 0);
}
