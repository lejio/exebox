# Incus — Ansible

Role: `infra/ansible/roles/incus/` (workers). Playbook: `playbooks/incus.yml`. Not part of Phase 1 `site.yml`. Overview / API contract: [OVERVIEW.md](OVERVIEW.md).

## Prerequisites

1. Phase 1 complete (`site.yml`)
2. Phase 2 Newt complete (`./infra/scripts/bootstrap.sh --newt`) — each worker has a Pangolin site
3. Hub raw TCP ports published — re-run `--pangolin` so Gerbil exposes `9443`–`9445` and UFW allows them (`pangolin_raw_tcp_ports`). Do not use `8443` (Gerbil SNI).
4. `pangolin_api_key` + `pangolin_org_id` in hubs `secrets.yml` (resource + target create permissions)
5. DNS `*.exebox.dev` → hub (unchanged from Pangolin)

## Run

```bash
./infra/scripts/bootstrap.sh --incus

# or
cd infra/ansible
ansible-playbook playbooks/incus.yml -i inventory/hosts.yml
```

Playbook:

1. `localhost` — ensure `inventory/group_vars/hubs/incus-client/{exebox-web.crt,exebox-web.key}` (openssl generate if missing)
2. `workers` — load hubs secrets; run `incus` role

## Role tasks

1. Assert Debian + API secrets + client cert present
2. Add Zabbly stable apt repo; install `incus`; enable service; add admin to `incus-admin`
3. If storage pool `default` missing: `incus admin init --preseed` (dir pool, `incusbr0`, HTTPS `127.0.0.1:8443`)
4. Ensure guest egress: `ipv4.nat=true`, UFW `route allow` bridge↔uplink (UFW deny-routed otherwise blocks TCP/UDP), `net.ipv4.ip_forward=1`
5. Ensure `core.https_address`; smoke `incus info` + `incus query /1.0/resources`
6. Copy `exebox-web.crt`; `incus config trust add-certificate` if not already trusted
7. Ensure `images:` simplestreams remote + profile `exebox` (disk + nic + `limits.memory=1GiB`; no `limits.cpu`)
8. Pangolin Integration API: ensure raw TCP resource (`http: false`, `protocol: tcp`, unique `proxyPort`) + target `localhost:8443` on the worker’s Newt site. If an existing resource has a stale `proxyPort`, delete and recreate (API cannot update `proxyPort` unless `allow_raw_resources` is enabled).
9. Write `/etc/exebox/incus/{endpoint,server_name,fingerprint,pool,proxy_port,ssh_jump,kvm,arch}` (+ optional `operator_pubkey` for warm pre-bake). With `incus_fingerprint_export_path` set (by the hub provisioner), also copy the fingerprint to that path on the control node
10. Install warm-pool agent (`exebox-pool.service` + timer) — see [POOL.md](POOL.md)
Defaults: [`roles/incus/defaults/main.yml`](../../infra/ansible/roles/incus/defaults/main.yml) (`incus_limits_memory: 1GiB`, `incus_pool_*`, `incus_operator_pubkey` / `incus_operator_pubkey_file`). Set the operator pubkey to the same key the CLI uses (`exebox init` / `config.json` `ssh_pubkey`) so warm claim can skip guest key inject.

CLI consumers: [`.agents/CLI/OVERVIEW.md`](../CLI/OVERVIEW.md). Warm pool: [POOL.md](POOL.md).

## Proxy port map

Optional conventional names for TF-seeded workers (Ansible defaults). Fleet Add Server allocates from the same 9443–9452 range, skipping ports already in use.

| Inventory host | `proxyPort` |
|----------------|-------------|
| `exebox-contabo` | 9443 |
| `exebox-oci-a` | 9444 |
| `exebox-oci-b` | 9445 |

Keep in sync with `pangolin_raw_tcp_ports` on the hub role.
