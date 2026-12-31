# CI — overview

On-demand GitHub Actions runners: one queued job, one fresh Incus container or VM, then deletion. Any number of workers. **Prototype.**

| Doc | Content |
|---|---|
| [PLAN.md](PLAN.md) | The machines, architecture, placement, lifecycle rules |
| [SECURITY.md](SECURITY.md) | Containers compared with VMs, threats, controls, known limits, permissions |
| [SETUP.md](SETUP.md) | Ordered steps, starting with one test job |
| [TELEMETRY.md](TELEMETRY.md) | Read-only JSON API for the agents dashboard |
| [CONTROL.md](CONTROL.md) | API for switching machines on and off |

## Code

| Piece | Path |
|---|---|
| Rules: placement, and when to create, keep and delete sandboxes | `ci-runner/src/controller.ts` |
| Which jobs may run | `ci-runner/src/policy.ts` |
| GitHub App client | `ci-runner/src/github.ts` |
| Incus client with fingerprint pinning | `ci-runner/src/incus.ts` |
| Job history and usage samples | `ci-runner/src/telemetry.ts` |
| Machine choices: enabled, preferred | `ci-runner/src/switches.ts` |
| Webhook, telemetry and control endpoints | `ci-runner/src/server.ts`, `signature.ts` |
| Settings (`EXEBOX_CI_*`) | `ci-runner/src/config.ts`, `ci-runner/deploy/ci.env.example`, `workers.example.json` |
| Sandbox image (x64 and arm64) | `ci-runner/image/` |
| Worker project, network, limits, and undo | `ci-runner/deploy/worker-setup.sh`, `worker-remove.sh` |
| Add a machine with one command | `ci-runner/deploy/add-worker.sh`, with `prepare-worker.sh` (on the worker), `pangolin-tunnel.py` (here), `hub-register.py` (on the hub) |
| Hub container | `ci-runner/Dockerfile`, `ci-runner/deploy/docker-compose.yml` |

## Things to know

- State lives in Incus: instances in project `exebox-ci` carry `user.exebox.ci`, `.created` and `.runner_id`. The
  service has no database. Two files hold telemetry history, which is safe to lose, and the machine switches; losing
  those enables every worker again.
- CI sandboxes are in their own Incus project, so the dashboard, CLI and warm pool do not see them.
- The JIT file path, uid 1001 and unit name in `incus.ts` must match `ci-runner/image/`.
- Subdomain `ci` is reserved in `web/src/lib/agent/names.ts`, `web/src/lib/pangolin/guest-names.ts` and
  `cli/src/pangolin.rs`.

## Tests

`./tests/run.sh ci` — see [TESTS.md](../../TESTS.md). Real Incus isolation is checked by hand with
`ci-runner/deploy/verify-isolation.sh`.
