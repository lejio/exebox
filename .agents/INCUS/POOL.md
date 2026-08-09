# Incus — warm environment pool

Each worker runs an `exebox-pool` agent that keeps a stock of ready sandboxes so `exebox up` can claim instead of cold-creating.

## Capacity

| Symbol | Formula / default |
|--------|-------------------|
| Slot size | 1 GiB RAM (`limits.memory`) — warm stock only; CLI/API may cold-create 2GiB/4GiB |
| Host reserve | 1 GiB |
| `max` | `floor((host_total_RAM − 1 GiB) / 1 GiB)` |
| `batch` | `max(1, floor(0.25 × max))` when `max ≥ 1`, else `0` |

Capacity is written to `/etc/exebox/incus/capacity` (JSON) on each agent run.

## Policy

1. On agent start / timer tick (exclusive lock): reclaim stale `warming` instances older than `READY_TIMEOUT` (failed/interrupted creates).
2. If `warm_ready == 0`, no fresh `warming` remains, and `total < max`, spawn `min(batch, max − total)` warm instances.
3. Failed creates delete the partial instance before the next slot attempt.
4. First-boot VM reboot blips (`stopped`) are tolerated — agent restarts and keeps waiting until timeout (only `error` hard-fails).
5. Warm create installs openssh, unlocks `ubuntu`, and — when `/etc/exebox/incus/operator_pubkey` is present — pre-bakes that key into `authorized_keys` and sets `user.exebox.ssh_ready=1`.
6. `exebox up` claims a warm-ready instance (**PATCH markers only — no Incus rename**).
7. If that claim emptied the warm stock (or cold create ran with empty stock), CLI kicks `systemctl start exebox-pool.service` on the worker **detached** (does not block claim).

Counted toward `total`: any instance with `user.exebox.*` config keys (warm + assigned + warming).

Warm cloud-init does **not** apt-install packages (guest DNS was often flaky when netplan listed the Incus bridge as primary resolver). Guest netplan now uses public DNS (`1.1.1.1` / `8.8.8.8`). The agent still installs openssh from the **host** via `apt-get download` + `incus file push`.

## Operator pubkey (warm pre-bake)

| Item | Detail |
|------|--------|
| Path | `/etc/exebox/incus/operator_pubkey` |
| Ansible | `incus_operator_pubkey` (string) or `incus_operator_pubkey_file` (control-node path). Example: [`group_vars/workers/incus.yml`](../../infra/ansible/inventory/group_vars/workers/incus.yml) |
| Must match | CLI `config.json` `ssh_pubkey` (same key pair as `IdentityFile`) |
| Effect | Claim skips guest SSH setup when `user.exebox.ssh_ready=1` |

If the file is missing/empty, warm stock is still claimable; the CLI falls back to a one-shot key inject (no re-lock sleep).

## Markers

| Key | Warm stock | After claim / cold create |
|-----|------------|---------------------------|
| `user.exebox.pool` | `warm` (or `warming` while booting) | `assigned` |
| `user.exebox.state` | `ready` when claimable | `ready` |
| `user.exebox.ssh_ready` | `1` when operator pubkey was pre-baked | unchanged / unset |
| `user.exebox.name` | unset / placeholder | human alias (e.g. `mybox`) |
| Instance name | `ebx-<8hex>` (legacy `warm-<8hex>` still claimable) | **unchanged** (stable Incus id) |

Human aliases starting with `warm-`, `ebx-`, or `ebxtmp-` are rejected by the CLI. Ephemeral execute uses `ebxtmp-<hex>`.

## Agent (worker)

| Piece | Path |
|-------|------|
| Script | `/usr/local/lib/exebox/pool-agent` (Python 3 + `incus`) |
| Env | `/etc/exebox/incus/pool.env` |
| Unit | `exebox-pool.service` (oneshot) |
| Timer | `exebox-pool.timer` (~60s safety net + on-boot) |
| Lock | `/run/exebox/pool.lock` |

Ansible: [`roles/incus/tasks/pool.yml`](../../infra/ansible/roles/incus/tasks/pool.yml), defaults `incus_pool_*` / `incus_operator_pubkey*` in [`defaults/main.yml`](../../infra/ansible/roles/incus/defaults/main.yml). Disable with `incus_pool_enabled: false`.

Warm create: VM if `/etc/exebox/kvm` is `yes`, else system container; profile `exebox`; openssh via host `apt-get download` + `incus file push`; optional operator pubkey bake. Stale `warming` leftovers are deleted on each agent tick.

## Claim path (CLI)

After worker discovery and placement (prefers workers with warm stock within KVM/arch tiers; `up` discovers in parallel):

1. PATCH `user.exebox.{name,hostname,pool,state,…}` on the existing warm id (**no rename** — Incus rejects renaming running VMs)
2. **`exebox up`:** one `GET …/state` for guest IPv4 (no ready poll loop); if `user.exebox.ssh_ready=1` skip guest setup, else `inject_authorized_key_once`; write SSH config
3. **`exebox execute` (ephemeral):** claim with alias `ebxtmp-<hex>`, `incus exec`, then stop+delete (no SSH key / SSH config)
4. Detached kick of pool agent when remaining warm count is 0
5. Cold create if no warm available: allocate `ebx-<8hex>` (`up`) or `ebxtmp-<hex>` (`execute`), full `ensure_guest_access` for `up`, then kick the agent
6. `--from <base>` skips warm claim (cold create from local image)

Hub SQLite `environments` stores `{ name: alias, instance_id: ebx-…, worker }` via BFF reconcile.

## Dashboard

Environments on `app.exebox.dev` come from hub SQLite (`environments` table) reconciled by the BFF on each poll:

1. Poll Incus Running/Ready instances
2. Upsert **assignable** ones (`user.exebox.pool=assigned` or `user.exebox.name`, never `warm`/`warming` pool markers)
3. Delete stale registry rows only for workers that were successfully polled
4. UI lists **registry ∩ live Incus** matched by `instance_id` (display name = alias); warm stock never enters SQLite
5. **Purge** (per row or purge all on the filtered list) force-stops + deletes the Incus instance and removes the registry row — same effect as `exebox down`

Defense in depth: [`mapEnvironment`](../../web/src/lib/incus/map.ts) still rejects warm markers. See [WEB/PROVISIONER.md](../WEB/PROVISIONER.md).

## Tests

- Agent: `python3 …/pool-agent.py --self-test` (capacity + operator_pubkey parse + inject script)
- CLI: `capacity` / `pool` (`ssh_ready`) / `resolve` / placement warm preference / name reject reserved prefixes / inject-once
- Ansible: role ships agent + timer + `operator_pubkey` task; defaults present
- Web: `isAssignableEnvironment` / `filterEnvironmentsByRegistry`; warm never mapped
- Provisioner: `environments` upsert / scoped reconcile / `instance_id` / delete
