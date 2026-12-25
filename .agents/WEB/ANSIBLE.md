# Web dashboard — Ansible

Role: `infra/ansible/roles/exebox_web/` (hubs). Playbook: `playbooks/exebox_web.yml` (also runs `exebox_provisioner` first). Overview: [OVERVIEW.md](OVERVIEW.md) · [PROVISIONER.md](PROVISIONER.md).

## Prerequisites

1. Phase 1 + Pangolin + Newt + Incus complete
2. `pangolin_api_key` + `pangolin_org_id` in hubs `secrets.yml` (site + resource/target + user list permissions)
3. Incus client cert at `inventory/group_vars/hubs/incus-client/exebox-web.{crt,key}`
4. Pangolin org domain `exebox.dev` present

## Run

```bash
./infra/scripts/bootstrap.sh --dashboard

# or
cd infra/ansible
ansible-playbook playbooks/exebox_web.yml -i inventory/hosts.yml
# provisioner only:
ansible-playbook playbooks/exebox_provisioner.yml -i inventory/hosts.yml
```

## Role tasks (`exebox_web`)

1. Assert API secrets + Incus client cert + `web/package.json` present
2. Install Node.js 22 on hub (build only)
3. Sync/build `web/` → `/opt/exebox/web` (`npm ci` + `npm run build`)
4. Install client cert/key; merge TF workers ∪ `/etc/exebox/fleet/hosts.json` → `incus-workers.json` (+ optional `kvm` from `exebox_has_kvm`, + `fingerprint`, see [below](#incus-fingerprints)) + `web.env`; generate `/etc/exebox/agent-api-keys` on first run; ensure `worker-settings.json`
5. Run **Docker** `exebox-web` on the external `pangolin` network; mount provisioner socket + workers/settings/fleet JSON + agent API keys (RO)
6. Pangolin Integration API: ensure **local** site, HTTP resource `app` + target `exebox-web:3080` + grant org users (SSO)
7. Pangolin HTTP resource `agent` + target `exebox-web:3080` with **SSO disabled** (Agent API Bearer keys)

Apex marketing is **not** a Pangolin resource — deploy [`site/`](../../site/) on Vercel ([SITE.md](SITE.md)).

## Incus fingerprints

`tasks/fingerprints.yml` fills `fingerprint` in `incus-workers.json`, which pins each worker's server certificate:

1. Read `/etc/exebox/incus/fingerprint` over SSH from every inventory worker (`delegate_to`). Unreachable workers and missing or malformed files do not fail the play.
2. Otherwise keep the fingerprint already in the hub's `incus-workers.json`, so a re-run never drops a pin.
3. Otherwise omit it and print a warning; the dashboard then accepts any certificate for that worker.

Fleet workers are not in the control node's inventory. The provisioner pins them during Add Server ([PROVISIONER.md](PROVISIONER.md)). Fleet workers added before this existed need the value copied by hand from the worker into `/etc/exebox/incus-workers.json`; later runs keep it.

## Role tasks (`exebox_provisioner`)

1. Install `/opt/exebox/provisioner` (build TypeScript)
2. Sync ansible tree to `/opt/exebox/ansible` for `--limit` playbooks
3. Ensure fleet registry + legacy JSON placeholders + provider env placeholders + SSH key
4. Ensure `/var/lib/exebox` for `exebox.db` (`EXEBOX_DB_PATH`)
5. systemd `exebox-provisioner` on `/run/exebox/provisioner.sock`

Build installs npm deps **including** `typescript`, runs `tsc`, then `npm prune --omit=dev` so runtime only keeps production packages.

Defaults: [`roles/exebox_web/defaults/main.yml`](../../infra/ansible/roles/exebox_web/defaults/main.yml), [`roles/exebox_provisioner/defaults/main.yml`](../../infra/ansible/roles/exebox_provisioner/defaults/main.yml).

## Why Docker (not host systemd)

Traefik uses `network_mode: service:gerbil` on the user-defined `pangolin` bridge. From Gerbil, host gateway IPs (`172.17.0.1` / `172.18.0.1`) do **not** reach host-native listeners — gateway timeouts. Sibling containers on `pangolin` are reachable via Docker DNS, so the app runs as `exebox-web` and the resource target is that hostname.

Incus remotes from the BFF use `https://gerbil:<proxyPort>` (same netns listeners as the public raw TCP ports) so the container does not hairpin through the hub public IP.
