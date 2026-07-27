import { loadConfig } from "./config.js";
import { openDb, USAGE_PRUNE_INTERVAL_MS } from "./db.js";
import { pruneOlderThan } from "./db/metrics.js";
import { migrateJsonIfNeeded } from "./migrate-json.js";
import { startServer } from "./server.js";

const cfg = loadConfig();
const db = openDb(cfg.dbPath);
migrateJsonIfNeeded(db, {
  computeGroupsPath: cfg.computeGroupsPath,
  workerSettingsPath: cfg.workerSettingsPath,
});

startServer(cfg, db);

const prune = () => {
  try {
    const n = pruneOlderThan(db);
    if (n > 0) {
      console.log(`exebox-provisioner: pruned ${n} usage samples`);
    }
  } catch (e) {
    console.error(
      "exebox-provisioner: usage prune failed:",
      e instanceof Error ? e.message : e,
    );
  }
};
prune();
setInterval(prune, USAGE_PRUNE_INTERVAL_MS);
