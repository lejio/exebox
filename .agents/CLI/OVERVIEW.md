# Exebox CLI — overview

Rust CLI (`cli/`) to create Incus sandboxes from a laptop and SSH into them as `<name>.exebox.dev`. Dashboard create UX is intentionally not used — environments are spun up from the terminal.

**Instance type:** KVM workers get Incus `virtual-machine`; workers without KVM (e.g. OCI Ampere) get Incus `container` (system container, host kernel). Same SSH path either way — no separate nspawn/LXD stack.

## Install

```bash
# Requires Rust (rustc/cargo)
cargo install --path cli
# or for local use:
cargo build --release --manifest-path cli/Cargo.toml
# binary: cli/target/release/exebox
```

## Commands

| Command | Purpose |
|---------|---------|
| `exebox init` | Write `~/.config/exebox/config.json` from Ansible inventory + Incus client cert |
| `exebox up <name>` | Create + start instance (VM or container); manage SSH for `<name>.exebox.dev` |
| `exebox ssh <name>` | `ssh ubuntu@<name>.exebox.dev` |
| `exebox down <name>` | Stop + delete instance; remove SSH host block |
| `exebox ls` | List instances across configured workers |
| `exebox execute …` | Run a command via worker `incus exec` (named or ephemeral) |
| `exebox save <name> --as <alias>` | Publish a sandbox as a reusable local base image |
| `exebox bases` | List saved bases across workers |
| `exebox bases rm <alias>` | Delete a saved base (image removed when last alias) |
| `exebox https <name>` | Ensure Pangolin route `https://<name>.<domain>` → guest `:80` (for sandboxes created before routing, or after IP change). `--public` (default) or `--private` |
| `exebox deploy [name]` | Sync + build + run a Node/Next.js app on a sandbox; guest HTTPS **private** (Pangolin login) by default; `--public` to open |
| `exebox share <name> --public|--private` | Toggle guest HTTPS visibility without re-deploying |

`exebox up` options: `--worker`, `--image`, `--from <base>`, `--type vm|container` (default from `worker.kvm`), `--memory 1|2|4` (GiB; default `1`). `--from` and `--image` are mutually exclusive. `--memory` above `1` skips warm-pool claim (warm stock is always 1GiB).

### Execute

```bash
# Ephemeral: create → run → tear down (no SSH config Host block)
exebox execute -- python3 -c 'print(2+2)'
exebox execute python3 -c 'print(2+2)'
exebox execute --from mybase -- npm test

# Named: run inside an existing sandbox
exebox execute -n mybox -- python3 -c 'print(2+2)'
```

Streams stdin/stdout/stderr to the laptop; exit code matches the remote command. Uses worker SSH + `incus exec` (no guest openssh setup). Pass a shell when you need pipes/globs: `exebox execute -- bash -lc '…'`. Status lines go to stderr: `Executing on <name|id>` before the command and `Finished [N.NNNs]` after (elapsed wall time of the remote command only). SSH runs with `-q` so the usual "Connection to … closed." line is suppressed. Ephemeral aliases are `ebxtmp-<hex>` (CLI always stop+deletes). Default ephemeral launches **claim warm stock** when available (same PATCH path as `exebox up`; `--from` skips warm and cold-creates from the base). Incus `ephemeral: true` is avoided so first-boot reboot does not auto-delete. Cold-create `wait_ready` tolerates transient `Stopped` (cloud-init / incus-agent reboot), matching the pool agent.

### Bases (clone / reuse)

Bases are **worker-local** Incus images under alias `exebox/base/<alias>` (no cross-worker copy in this phase).

```bash
exebox up mydev
# customize (apt, dotfiles, …)
exebox save mydev --as mybase          # stop → publish → restart (unless --leave-stopped)
exebox up newbox --from mybase         # place only on a worker that has the image
exebox bases
exebox bases rm mybase
```

`exebox up --from` skips warm-pool claim (cold create from the local image).

### Deploy (Node / Next.js)

From a project root:

```bash
exebox deploy                    # name = directory basename; HTTPS private
exebox deploy flashcards --public --memory 2
exebox share flashcards --private
```

Pipeline: ensure sandbox (`up` if missing) → tar sync (excludes `node_modules`, `.next`, `.git`, …) via worker `incus file push` → Node 22 + `cap_net_bind_service` (waits for apt locks; requires npm / upgrades non-v22) → `npm ci` / build → systemd `exebox-app.service` on `:80` → Pangolin route → edge health check.

Optional `exebox.toml` in the project (CLI flags win):

```toml
name = "flashcards"
memory = 2          # 1 | 2 | 4
public = false
# port = 80

[build]
install = "npm ci"
command = "npm run build"

[start]
command = "node server.js"
cwd = ".next/standalone"
```

Auto-detect: `package.json` + `next` → Next standalone (`output: "standalone"` required in `next.config`; deploy will not rewrite your config). Plain Node uses `npm run build` (if present) and `npm start`. Next.js sandboxes default to **2GiB** when memory is omitted.

Visibility:

- `exebox up` / `exebox https` — **public** (SSO off), same as today
- `exebox deploy` — **private** (SSO on + org Member/user grants) unless `--public` or `public = true`
- `exebox share` — flip later without syncing code

Guest HTTPS still needs a healthy worker Newt tunnel. If the guest answers on `:80` but `https://<name>.<domain>` fails (502/504/timeout), deploy errors with a Newt hint and does **not** install socat/Traefik workarounds.


## How it works

1. **Placement** — prefer reachable KVM workers for the chosen arch; if none, use a non-KVM worker (container). Arch preference: host arch when available, else amd64 KVM when present. Within a tier, prefer workers with warm-ready stock (unless `--from`). Worker Incus discovery (SSH tunnel + list) for `up` and ephemeral `execute` runs **in parallel**.
2. **Incus API (default `transport: ssh`)** — laptop SSHs to the worker (`ssh_jump`) and local-forwards `127.0.0.1:8443` (Incus). No public hub ports required. Uses `~/Library/Application Support/exebox/known_hosts` (macOS) / `~/.config/exebox/known_hosts` (Linux).
3. **Optional `transport: https`** — laptop → hub `:9443–9445` (Pangolin raw TCP). Often blocked by provider edge firewall even when the hub BFF works via Docker `gerbil`.
4. **Guest networking** — static IPv4 on `incusbr0` (DHCP from cloud images is unreliable here). Gateway CIDR from Incus network config.
5. **Warm claim (fast path)** — PATCH pool markers on an existing `ebx-<hex>` (no rename). Single `instance_state` for IPv4 (no ready poll). If `user.exebox.ssh_ready=1`, skip guest SSH setup (operator pubkey was pre-baked by the pool agent). Else one-shot key inject (no 2s re-lock sleep). Pool refill is kicked detached.
6. **Cold create** — allocate `ebx-<hex>`, wait for agent/IP, then install openssh via worker download + `incus file push`, unlock the guest user, inject `ssh_pubkey` (with re-lock retry). Cloud-init user-data sets `lock_passwd: false`.
7. **Guest SSH** — managed SSH config uses `ProxyCommand` through the worker and a dedicated Exebox `known_hosts` (not only `~/.ssh/known_hosts`). `exebox up`/`down` run `ssh-keygen -R` for the guest IP/DNS so recreate-at-same-IP does not trip host-key mismatch.
8. **Guest HTTPS** — when `config.json` has `pangolin` (`api_base` / `api_key` / `org_id` from `exebox init` + hubs `secrets.yml`), `up` creates a Pangolin HTTP resource `guest-<name>` (subdomain `<name>`, **SSO off / public**) targeting `guest_ip:guest_http_port` (default **80**). `deploy` uses the same route with **SSO on / private** by default on the worker’s Newt site. `down` deletes it. `exebox https <name>` re-creates/refreshes the route for an existing sandbox (e.g. created before Pangolin was configured). Wildcard DNS `*.exebox.dev` must already point at the hub.
9. **Execute** — same worker placement (warm prefer unless `--from`); worker discovery runs **in parallel** (shared with `up`); ephemeral claims warm when available then `incus exec` + stop/delete; named runs `incus exec` on an existing sandbox. No guest openssh setup.

```
# BEGIN EXEbox
Host mybox.exebox.dev
  User ubuntu
  ProxyCommand ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile="…/exebox/known_hosts" -W %h:%p exebox@<worker-ip>
  HostName <guest-incusbr0-ip>
  UserKnownHostsFile "…/exebox/known_hosts"
  StrictHostKeyChecking accept-new
  IdentityFile ~/.ssh/exebox
  IdentitiesOnly yes
# END EXEbox
```

`ssh_pubkey` in config selects which key is injected into the guest; the matching private key is written as `IdentityFile` so OpenSSH does not fall back to `id_rsa` / agent-only keys. Paths with spaces (macOS `Application Support`) are quoted in `UserKnownHostsFile`.
## Config

Path (macOS): `~/Library/Application Support/exebox/config.json`  
Path (Linux): `~/.config/exebox/config.json`

- `transport` — `ssh` (default) or `https`
- `client_cert` / `client_key` — reuse gitignored `infra/ansible/inventory/group_vars/hubs/incus-client/exebox-web.{crt,key}` (v1)
- `ssh_pubkey` — injected into guests (cold create / warm fallback); must match worker `/etc/exebox/incus/operator_pubkey` for warm pre-bake skip
- `workers[]` — `endpoint`, `arch`, `ssh_jump`, `kvm`, optional `fingerprint` (SHA-256 hex; pins the Incus server cert. `exebox init` does not set it)
- `image` — default `ubuntu/24.04/cloud` (simplestreams)
- `profile` — `exebox` (Ansible-managed on workers; `limits.memory=1GiB`, CPU shared)
- `known_hosts` — sibling file used only for Incus API SSH tunnels
- `pangolin` — optional `{ api_base, api_key, org_id }` for guest HTTPS (`exebox init` loads from hubs `secrets.yml` when present)
- `guest_http_port` — Pangolin target port inside the guest (default `80`)

`exebox init` reads `infra/ansible/inventory/hosts.yml` (or `--inventory`) and hub `ansible_host` for remote URLs.

## Resource limits

Each sandbox gets **`limits.memory`** of **`1GiB` (default), `2GiB`, or `4GiB`** via `exebox up --memory` / Agent API `memory` (profile default remains `1GiB`; create config overrides). Worker CPU cores stay a **shared pool** — no `limits.cpu`, so envs oversubscribe and time-slice. RAM is the packing limit for warm stock:

- Slot size for capacity math / warm pool: **1 GiB**
- `max = floor((host_RAM − 1 GiB) / 1 GiB)`
- Warm stock target per refill: `batch = max(1, floor(0.25 × max))`
- Requests for **2GiB or 4GiB** always **cold-create** (skip warm claim) and set `limits.memory` + `user.exebox.memory` accordingly

Workers run `exebox-pool` (systemd) to keep warm stock; `exebox up` claims a ready `ebx-<hex>` (or legacy `warm-<hex>`) instance when available and `--memory` is default/1GiB (**PATCH only — no rename**), skips guest setup when `user.exebox.ssh_ready=1`, then kicks a refill (detached) when the last free warm is taken. Details: [`.agents/INCUS/POOL.md`](../INCUS/POOL.md). Human aliases starting with `warm-`, `ebx-`, or `ebxtmp-` are reserved.

## Prerequisites

1. `./infra/scripts/bootstrap.sh --incus` (images remote + `exebox` profile + `/etc/exebox/incus/ssh_jump`)
2. Client cert present under `incus-client/`
3. Laptop SSH as `exebox` to each worker (same key as Ansible)
4. `kvm: true` (`/etc/exebox/kvm == yes`) → VMs; `kvm: false` → system containers

## Out of scope (later)

- Creating environments from `app.exebox.dev`
- Per-user CLI certificates (still shared `exebox-web` identity)
- QEMU TCG / systemd-nspawn / separate LXD as parallel runtimes
- Multi-port / path-based guest publishing (single `:guest_http_port` target today)

## Tests

```bash
cargo test --manifest-path cli/Cargo.toml
./tests/run.sh cli
```

Unit coverage: name validation + deploy `exebox.toml` merge / Next vs Node detect / visibility flags (incl. reserved hub subdomains), SSH config merge, worker placement (KVM prefer + non-KVM fallback + warm prefer), `instance_type_for`, inventory → workers parse, cloud-init snippet, create-instance `limits.memory` (default `1GiB`, optional `2GiB`/`4GiB` via `--memory`) / alias vs opaque id / local vs remote image / ephemeral flag, base alias `exebox/base/…`, guest `incus exec` shell quoting, alias resolve, Pangolin guest-HTTPS helpers (`guest_resource_name`, secrets parse, Visibility / Member role pick), deploy config/detect. Shell suite also asserts `wait_ready` tolerates first-boot `Stopped` and execute does not set Incus `ephemeral: true`.
