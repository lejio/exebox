import { existsSync, renameSync } from "node:fs";
import type { ExeboxDb } from "./db.js";
import { countGroups, loadGroupsFromDb, saveGroupsToDb } from "./db/groups.js";
import {
  countWorkerSettings,
  loadWorkerSettingsFromDb,
  saveWorkerSettingsToDb,
} from "./db/worker-settings.js";
import { loadComputeGroups } from "./groups.js";
import { loadWorkerSettings } from "./worker-settings.js";

/**
 * One-time import: if DB tables are empty and legacy JSON files exist,
 * copy into SQLite then rename sources to `*.migrated`.
 */
export function migrateJsonIfNeeded(
  db: ExeboxDb,
  paths: { computeGroupsPath: string; workerSettingsPath: string },
): { groups: boolean; workerSettings: boolean } {
  const result = { groups: false, workerSettings: false };

  if (countGroups(db) === 0 && existsSync(paths.computeGroupsPath)) {
    const file = loadComputeGroups(paths.computeGroupsPath);
    if (file.groups.length > 0) {
      saveGroupsToDb(db, file);
      renameSync(paths.computeGroupsPath, `${paths.computeGroupsPath}.migrated`);
      result.groups = true;
      console.log(
        `exebox-provisioner: migrated ${file.groups.length} compute groups from JSON`,
      );
    }
  }

  if (
    countWorkerSettings(db) === 0 &&
    existsSync(paths.workerSettingsPath)
  ) {
    const file = loadWorkerSettings(paths.workerSettingsPath);
    if (Object.keys(file.workers).length > 0) {
      saveWorkerSettingsToDb(db, file);
      renameSync(
        paths.workerSettingsPath,
        `${paths.workerSettingsPath}.migrated`,
      );
      result.workerSettings = true;
      console.log(
        `exebox-provisioner: migrated ${Object.keys(file.workers).length} worker settings from JSON`,
      );
    }
  }

  // Touch load paths so empty DBs stay consistent after failed partial imports
  void loadGroupsFromDb(db);
  void loadWorkerSettingsFromDb(db);

  return result;
}
