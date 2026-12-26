import { loadConfig } from "./config.js";
import { Controller } from "./controller.js";
import { GitHubClient } from "./github.js";
import { IncusClient } from "./incus.js";
import { createWebhookServer } from "./server.js";
import { ALL_ENABLED, Switches } from "./switches.js";
import { Telemetry } from "./telemetry.js";

const cfg = loadConfig();
const workers = cfg.workers.map((w) => ({ cfg: w, host: new IncusClient(cfg, w) }));
// Read even without a control token, so earlier choices still hold.
const switches =
  cfg.switchesFile === null
    ? null
    : new Switches(cfg.switchesFile, cfg.workers.map((w) => w.name));
const telemetry = new Telemetry(cfg.historyFile);
const controller = new Controller(
  cfg,
  new GitHubClient(cfg),
  workers,
  telemetry,
  switches ?? ALL_ENABLED,
);
const overview = () =>
  telemetry.overview(controller.status(), switches?.preferred() ?? null);

const server = createWebhookServer(
  { ...cfg, accepts: (labels) => controller.accepts(labels) },
  (runId) => void controller.kick(runId),
  cfg.telemetryTokenHash === null
    ? null
    : {
        tokenHash: cfg.telemetryTokenHash,
        overview,
        list: (limit) => telemetry.list(limit),
        one: (id) => telemetry.one(id),
      },
  cfg.controlTokenHash === null || switches === null
    ? null
    : {
        tokenHash: cfg.controlTokenHash,
        overview,
        hasWorker: (name) => switches.has(name),
        setEnabled: (name, enabled) => {
          switches.setEnabled(name, enabled);
          void controller.kick();
        },
        setPreferred: (name) => {
          switches.setPreferred(name);
          void controller.kick();
        },
      },
);
server.listen(cfg.port, () => {
  const slots = cfg.workers.map((w) => `${w.name}=${w.slots}`).join(", ");
  console.log(`exebox-ci for ${cfg.repo} on :${cfg.port}, slots: ${slots}`);
});

const timer = setInterval(() => void controller.kick(), cfg.tickMs);
void controller.kick();

const source = {
  status: () => controller.status(),
  hosts: new Map(workers.map((w) => [w.cfg.name, w.host])),
};
let sampling = false;
const sampler = setInterval(() => {
  if (sampling) return;
  sampling = true;
  void telemetry.sample(source).finally(() => (sampling = false));
}, cfg.sampleMs);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    // Sandboxes stay up. The next start picks them up from Incus.
    clearInterval(timer);
    clearInterval(sampler);
    controller.stop();
    server.close();
    server.closeAllConnections();
    setTimeout(() => process.exit(0), 100);
  });
}
