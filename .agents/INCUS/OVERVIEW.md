# Incus — overview

Incus is the sandbox hypervisor on each **worker**. The Exebox dashboard talks to each worker’s Incus HTTPS API (mTLS) to list open sandboxes and read host/instance RAM and SSD stats. Deploy the UI with `./infra/scripts/bootstrap.sh --dashboard` — see [WEB/OVERVIEW.md](../WEB/OVERVIEW.md). Stage docs: [ANSIBLE.md](ANSIBLE.md).

## Hosts

| Role | Component |
|------|-----------|
| `worker` (any inventory / fleet host) | Incus + Newt |
| `hub` | Publishes raw TCP ports to each worker’s Incus API through Newt (does not run Incus) |

Optional TF-seeded workers often use conventional names `exebox-contabo`, `exebox-oci-a`, `exebox-oci-b` (ports 9443–9445 in Ansible defaults). UI-added workers get fleet-allocated ports.

## Dashboard API contract

The webapp uses a shared client cert (`exebox-web`) against **each worker remote**. Poll these endpoints:

| Dashboard need | Incus API | Notes |
|----------------|-----------|--------|
| Open sandboxes | `GET /1.0/instances?recursion=1` | Filter `status == Running` (and optionally `Ready`) |
| Per-sandbox RAM / CPU / disk / net / `started_at` | `GET /1.0/instances/{name}/state` | Live counters; environments panel shows RAM + uptime from `started_at` |
| Host RAM / CPU | `GET /1.0/resources` | Worker capacity vs usage |
| Host SSD / pool usage | `GET /1.0/storage-pools?recursion=1` | `default` dir pool on the worker disk |
| Optional time-series | `GET /1.0/metrics` | OpenMetrics; same TLS listener; later / uPlot |

Cert type must be full **client** (not metrics-only) so list/state/resources and later create/stop work.

### Public remotes (raw TCP via Pangolin)

Pangolin raw TCP has **no FQDN** — clients connect to the hub public IP and a dedicated proxy port:

| Worker | Resource name | Hub proxy port | Backend |
|--------|---------------|----------------|---------|
| Optional TF name `exebox-contabo` | `incus-contabo` | `9443` | `localhost:8443` on site |
| Optional TF name `exebox-oci-a` | `incus-oci-a` | `9444` | `localhost:8443` on site |
| Optional TF name `exebox-oci-b` | `incus-oci-b` | `9445` | `localhost:8443` on site |
| UI-added / other workers | `incus-<suffix>` | `9443`–`9452` (fleet-allocated; 9443–9445 reserved if those TF names exist) | `localhost:8443` on site |

Hub ports are **9443–9452** (pre-expanded for Add Server), not 8443 — Gerbil’s built-in SNI proxy owns `:8443` by default and would steal TLS from an Incus remote on that port.

Example remote URL: `https://<hub-public-ip>:9443`. TLS is end-to-end to Incus (Pangolin pipes TCP). Authenticate with the `exebox-web` client cert + key. The dashboard BFF uses `https://gerbil:<proxyPort>` on the hub Docker network instead of the public IP.

Hub must publish those ports on Gerbil (`pangolin_raw_tcp_ports`), open them in UFW, and define Traefik entrypoints `tcp-<port>` — re-run `./infra/scripts/bootstrap.sh --pangolin` after pulling this change if the stack was already deployed. If public clients time out while the BFF works, check the provider/edge firewall (Ionos panel) in addition to UFW.

Do **not** publish raw TCP on `:8443` — Gerbil’s built-in SNI proxy already binds that port in the shared netns (`network_mode: service:gerbil`), and Traefik will crash with “address already in use”. Hub proxy ports are `9443`–`9452`; Traefik entrypoints `tcp-<port>` are required for those (generated from `pangolin_raw_tcp_ports`).

### Client certificate (control node)

Gitignored path:

```
infra/ansible/inventory/group_vars/hubs/incus-client/
  exebox-web.crt
  exebox-web.key
```

Generated automatically on first `--incus` if missing. Never commit the key. Dashboard / BFF should load these as the Incus HTTPS client identity.

### On-disk metadata (workers)

| Path | Meaning |
|------|---------|
| `/etc/exebox/incus/endpoint` | Public `https://<hub-ip>:<proxyPort>` |
| `/etc/exebox/incus/server_name` | Inventory hostname |
| `/etc/exebox/incus/fingerprint` | Server cert SHA-256 fingerprint (hex, no colons) |
| `/etc/exebox/incus/pool` | Storage pool name (`default`) |
| `/etc/exebox/incus/proxy_port` | Pangolin hub proxy port for this worker |
| `/etc/exebox/incus/ssh_jump` | `exebox@<public-ip>` — ProxyJump target for CLI SSH |
| `/etc/exebox/incus/kvm` | `yes` / `no` — copy of `/etc/exebox/kvm` for placement |
| `/etc/exebox/incus/arch` | Worker arch (`amd64` / `arm64`) |

Phase 1 facts remain useful for the UI: `/etc/exebox/{hostname,arch,kvm,virt_flags}`.

### Images + profile (CLI)

- Remote `images:` → `https://images.linuxcontainers.org` (simplestreams)
- Profile `exebox`: root disk on `default` + `eth0` on `incusbr0` + `limits.memory=1GiB`
- **CPU is shared** across sandboxes on the worker (no `limits.cpu`); RAM is the hard per-env budget

### Sandbox naming (CLI)

The [`exebox` CLI](../CLI/OVERVIEW.md) creates instances with:

- Incus type `virtual-machine` when the worker has KVM; `container` otherwise (same profile / SSH path)
- Opaque Incus instance name `ebx-<8hex>` (stable); human alias in `user.exebox.name` / hub SQLite
- Config keys: `limits.memory` (`1GiB`), `user.exebox.name`, `user.exebox.hostname`, `user.exebox.instance_type`, `user.exebox.pool` (`assigned` or `warm`), `cloud-init.user-data` (SSH key + hostname)

**Warm pool:** each worker’s `exebox-pool` agent keeps ~25% of RAM capacity as ready `ebx-<hex>` instances. `exebox up` claims one (PATCH markers + key inject, **no rename**) when available. See [POOL.md](POOL.md).

Dashboard lists Running/Ready **assigned** instances (warm stock is filtered out). Coding agents create/claim via the hub Agent API — see [WEB/AGENT_API.md](../WEB/AGENT_API.md).

Browser HTTPS for `<name>.exebox.dev` is not wired yet (wildcard DNS hits the hub; Pangolin per-env HTTP is a later slice).

## Listen address

Incus binds `core.https_address` to `127.0.0.1:8443` only. Workers do not open 8443 on UFW; reachability is via Newt → Pangolin raw TCP.

## Storage / network defaults

- Pool: `default`, driver `dir`
- Bridge: `incusbr0` (IPv4 auto, IPv6 off)
- Default profile: root disk on `default` + `eth0` on `incusbr0`
- Profile `exebox`: same devices + `limits.memory=1GiB` (used by CLI `exebox up`; CPU oversubscribed)
- Image remote: `images:` → linuxcontainers.org simplestreams
