# CI runners — plan for approval

Status: **prototype, not deployed.** Updated 2026-12-24.

**Decision:** Carbonide's CI will run on exebox, spread over three workers, using Incus containers where a worker has no
KVM. This reverses the earlier decision to park the work. Until an exebox test job passes and the switch is
approved, `ci.yml` stays on GitHub's free `ubuntu-26.04` runner.

**Decision:** jobs run in containers on the workers without KVM, and in VMs where there is KVM. Deploying, pushing and
GitHub changes each still need approval.

GitHub advises that self-hosted runners "should almost never be used for public repositories"
([secure use](https://docs.github.com/en/actions/reference/security/secure-use)). [SECURITY.md](SECURITY.md) says what
is done about that and what risk remains.

## The machines

| | exebox-oci-a, exebox-oci-b | exebox-contabo |
|---|---|---|
| Architecture | aarch64 | x86_64 |
| Sandbox | Container (no KVM) | VM |
| Jobs at once | 1 | 1 |
| Per job | 2 CPUs at half weight, 4 GiB, 15 GiB disk | 2 CPUs, 4 GiB, 20 GiB disk |

Sizes, versions, update state and what else each machine hosts belong in `MACHINES.local.md` in this folder. Git ignores
that file, because this repository is public.

### Does one job starve a small worker?

A job may use every CPU, so without a limit it would share them equally with incusd, Newt and the warm pool. Its CPU
weight is therefore half the default (`limits.cpu.allowance: 50%`). It still uses idle CPUs fully, but the machine's own
services get twice its share when they need it. Disk speed is not limited, so other sandboxes can be slower during
`npm ci`. The first test job should confirm this.

### Disk

With `--disk-gib 15` the CI pool can grow to 25 GiB. The setup script refuses a pool that would leave less than 8 GiB free.

## Shape

```
GitHub ── workflow_job webhook (signed) ──▶ ci.<base> ──▶ exebox-ci (hub)
   ▲                                          ▲             │ one restricted Incus certificate
   └── App token: runners, job lookups ───────┼─────────────┤
                                              │             ├──▶ exebox-oci-a    container
   Carbonide agents dashboard ── read token ──┘             ├──▶ exebox-oci-b    container
                                                            └──▶ exebox-contabo  VM
```

1. The webhook wakes the service. It checks the signature, then reads the real job state from GitHub's API.
2. It picks a worker, creates a sandbox from the `ci-runner` image, and waits until it takes commands.
3. It asks GitHub for a one-job runner config, writes it into the sandbox, and starts the runner without waiting.
4. After one job, GitHub removes the runner, the sandbox powers off, and the service deletes it.

It calls Incus directly, not the Agent API. That API gives each sandbox a public address, has no CPU or network limits,
and its key controls every sandbox.

## Placement

- A job can run on a worker if the worker has every label the job asks for. Labels are `self-hosted`, `linux`,
  `exebox`, and `arm64` or `x64`.
- `runs-on: exebox` means any worker. `runs-on: [exebox, arm64]` or `[exebox, x64]` picks the architecture.
- Among those, the worker with the most free slots wins. On a tie, the first in `workers.json` wins, so the OCI
  machines are listed before Contabo.
- The user can switch workers off, or prefer one, from the agents dashboard. A preferred worker that can take the job
  comes before the most-free-slots rule. See [CONTROL.md](CONTROL.md).
- Slots are set per worker and enforced twice: by the service and by the worker's Incus project.
- A worker that does not answer is skipped and tried again after 30 seconds. One that fails to create a sandbox is
  paused for 15 seconds, doubling up to 10 minutes. Other workers take its jobs meanwhile.
- A job already running on a worker that dies fails in GitHub and must be re-run by hand.
- GitHub gives a job to any idle runner that fits, so the service keeps the number of runners right rather than tying
  each one to a job.

## Lifecycle rules

| Sandbox condition | Action |
|---|---|
| Job finished, or GitHub no longer has the runner | Delete |
| Stopped, or its creation was interrupted | Delete |
| Its job comes from a fork, or another workflow or event | Delete |
| A fork job is waiting for our label | Withdraw all idle runners and create none until it is gone |
| Idle for 10 minutes, its worker was switched off, or no queued job needs it | Remove the runner from GitHub, then delete |
| Older than 40 minutes | Delete, even if GitHub cannot be reached |

The sandbox also stops itself after 30 minutes. A check every 60 seconds covers lost webhooks.

## Will Carbonide's CI work on arm64?

Probably, but it has not been run. Node 22, the runner, Electron 45.8.2 and the native npm packages in
`package-lock.json` all have arm64 Linux builds, and tests use jsdom, not a real Electron window. The first test job
answers this. If it fails, use `[exebox, x64]`, which leaves only Contabo.

## Rollout, each step with your approval

The exact steps are in [SETUP.md](SETUP.md): one OCI worker and one test job first, then the other workers, then `ci.yml`.

## Not covered by the prototype

- It has never run against real Incus, a real container or VM, or real GitHub. Tests use stand-ins.
- Start times are unknown.
- There is no Ansible role; deployment is by the scripts and compose file in `ci-runner/`.
- The warm-pool agent does not count CI sandboxes, so leave memory free for them.
