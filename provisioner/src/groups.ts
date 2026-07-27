import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { randomBytes } from "node:crypto";

export type ComputeGroup = {
  id: string;
  name: string;
  notes?: string;
  createdAt: string;
};

export type ComputeGroupsFile = {
  groups: ComputeGroup[];
};

export const EMPTY_GROUPS: ComputeGroupsFile = { groups: [] };

export function loadComputeGroups(path: string): ComputeGroupsFile {
  if (!existsSync(path)) return { groups: [] };
  const raw = readFileSync(path, "utf8").trim();
  if (!raw) return { groups: [] };
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== "object") {
    throw new Error(`Invalid compute groups at ${path}`);
  }
  const groups = (parsed as ComputeGroupsFile).groups;
  if (!Array.isArray(groups)) {
    throw new Error(`Invalid compute groups at ${path}: groups array required`);
  }
  const out: ComputeGroup[] = [];
  for (const row of groups) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const id = typeof r.id === "string" ? r.id.trim() : "";
    const name = typeof r.name === "string" ? r.name.trim() : "";
    if (!id || !name) continue;
    const g: ComputeGroup = {
      id,
      name,
      createdAt:
        typeof r.createdAt === "string" && r.createdAt
          ? r.createdAt
          : new Date(0).toISOString(),
    };
    if (typeof r.notes === "string" && r.notes.trim()) {
      g.notes = r.notes.trim();
    }
    out.push(g);
  }
  return { groups: out };
}

export function saveComputeGroups(path: string, file: ComputeGroupsFile): void {
  mkdirSync(dirname(path), { recursive: true });
  const payload = `${JSON.stringify(file, null, 2)}\n`;
  JSON.parse(payload);
  writeFileSync(path, payload, { mode: 0o644 });
}

export function newGroupId(): string {
  return `grp_${randomBytes(8).toString("hex")}`;
}

export function createComputeGroup(
  file: ComputeGroupsFile,
  input: { name: string; notes?: string },
): { file: ComputeGroupsFile; group: ComputeGroup } {
  const name = input.name.trim();
  if (!name) throw new Error("name is required");
  if (name.length > 64) throw new Error("name must be at most 64 characters");
  const notes = input.notes?.trim();
  if (notes && notes.length > 500) {
    throw new Error("notes must be at most 500 characters");
  }
  if (
    file.groups.some((g) => g.name.toLowerCase() === name.toLowerCase())
  ) {
    throw new Error(`group name already exists: ${name}`);
  }
  const group: ComputeGroup = {
    id: newGroupId(),
    name,
    createdAt: new Date().toISOString(),
  };
  if (notes) group.notes = notes;
  return { file: { groups: [...file.groups, group] }, group };
}

export function updateComputeGroup(
  file: ComputeGroupsFile,
  id: string,
  patch: { name?: string; notes?: string | null },
): { file: ComputeGroupsFile; group: ComputeGroup } {
  const idx = file.groups.findIndex((g) => g.id === id);
  if (idx < 0) throw new Error(`group ${id} not found`);
  const prev = file.groups[idx];
  const next: ComputeGroup = { ...prev };

  if ("name" in patch && patch.name !== undefined) {
    const name = String(patch.name).trim();
    if (!name) throw new Error("name is required");
    if (name.length > 64) throw new Error("name must be at most 64 characters");
    if (
      file.groups.some(
        (g) => g.id !== id && g.name.toLowerCase() === name.toLowerCase(),
      )
    ) {
      throw new Error(`group name already exists: ${name}`);
    }
    next.name = name;
  }

  if ("notes" in patch) {
    if (patch.notes === null || patch.notes === undefined) {
      delete next.notes;
    } else {
      const notes = String(patch.notes).trim();
      if (!notes) delete next.notes;
      else if (notes.length > 500) {
        throw new Error("notes must be at most 500 characters");
      } else next.notes = notes;
    }
  }

  const groups = [...file.groups];
  groups[idx] = next;
  return { file: { groups }, group: next };
}

export function deleteComputeGroup(
  file: ComputeGroupsFile,
  id: string,
): ComputeGroupsFile {
  if (!file.groups.some((g) => g.id === id)) {
    throw new Error(`group ${id} not found`);
  }
  return { groups: file.groups.filter((g) => g.id !== id) };
}
