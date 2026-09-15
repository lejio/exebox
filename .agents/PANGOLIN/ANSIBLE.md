# Pangolin — Ansible

Roles: `infra/ansible/roles/pangolin/` (hubs), `infra/ansible/roles/newt/` (workers). Playbooks: `playbooks/pangolin.yml`, `playbooks/newt.yml`. Not part of Phase 1 `site.yml`.

Overview / DNS / ports / API: [OVERVIEW.md](OVERVIEW.md).

## Prerequisites

1. Phase 1 complete (`site.yml`; inventory has hub in `hubs` and workers in `workers`)
2. DNS A records for `pangolin.exebox.dev`, `api.exebox.dev` (or `*`), and `*.exebox.dev` → hub IP
3. Secrets file:

```bash
cp infra/ansible/inventory/group_vars/hubs/secrets.yml.example \
   infra/ansible/inventory/group_vars/hubs/secrets.yml
# set pangolin_server_secret to: openssl rand -hex 32
```

`secrets.yml` is gitignored. Must live under `inventory/group_vars/` (Ansible loads group vars relative to the inventory file).

## Run — hub (Pangolin)

```bash
./infra/scripts/bootstrap.sh --pangolin

# or
cd infra/ansible
ansible-playbook playbooks/pangolin.yml -i inventory/hosts.yml
```

### Pangolin role tasks

1. Assert `pangolin_server_secret` (≥ 32 chars)
2. Install Docker Engine + Compose plugin: remove any `*docker*` apt source fragments first (apt is broken while Signed-By conflicts), then add the official Docker repo; enable `docker`; add admin user to `docker` group
3. UFW: `80/tcp`, `443/tcp`, `51820/udp`, `21820/udp`, plus `pangolin_raw_tcp_ports` (`9443`–`9445` for Incus remotes; avoid `8443` — Gerbil SNI)
4. Create `/opt/pangolin` layout
5. Template `docker-compose.yml` (including raw TCP port publishes + optional Traefik DNS-01 env), `config/config.yml` (`enable_integration_api: true`, `allow_raw_resources: true`, optional `prefer_wildcard_cert`), Traefik static + dynamic configs (dashboard + `api.exebox.dev` → port 3003 + `tcp-<port>` entrypoints; DNS-01 / `*.base` when `pangolin_acme_challenge: dns`)
6. `docker compose up -d`; wait for Pangolin API health

Defaults: [`roles/pangolin/defaults/main.yml`](../../infra/ansible/roles/pangolin/defaults/main.yml) (`exebox.dev`, `pangolin.exebox.dev`, `api.exebox.dev`, LE email, `pangolin_acme_challenge: http`, **pinned** Pangolin/Gerbil image tags — see [OVERVIEW.md version matrix](OVERVIEW.md#version-matrix-pin-together)).

### Safe stack restart (hub)

Traefik uses `network_mode: service:gerbil`. **Never** `docker restart gerbil` alone (leaves Traefik on a dead netns → Cloudflare 521).

```bash
# After Ansible --pangolin installs the helper:
sudo /usr/local/bin/restart-pangolin-stack

# Or from the repo on a machine that can SSH/run on the hub:
sudo PANGOLIN_DIR=/opt/pangolin ./infra/scripts/restart-pangolin-stack.sh
```

The script force-recreates **gerbil + traefik**, then waits for `pangolin.exebox.dev` and listeners on `9443–9445`.

If you change `/opt/pangolin/config/config.yml` (especially `gerbil.base_endpoint`), also recreate **pangolin** so it reloads the file — Gerbil-only restart is not enough:

```bash
cd /opt/pangolin && sudo docker compose up -d --force-recreate
# then ensure Traefik reattached (compose usually does this):
sudo /usr/local/bin/restart-pangolin-stack
```

Ansible handler `Restart pangolin stack` uses `docker compose up -d --force-recreate` for the whole stack (safe).
### Wildcard TLS (optional, for guest HTTPS)

See [OVERVIEW.md](OVERVIEW.md#wildcard-tls-guest-https). Set `pangolin_acme_challenge: dns` + `pangolin_acme_dns_env` in `secrets.yml`, then re-run `--pangolin`.

### Post-install (once)

```bash
ssh exebox@<hub-ip>
cd /opt/pangolin
sudo docker compose logs pangolin | grep -i token
```

Open `https://pangolin.<base>/auth/initial-setup`, paste the setup token, create admin, then create an organization.

First Let’s Encrypt cert can take a minute; refresh if the browser warns about TLS.

### Integration API key (once, for Newt / agent automation)

1. Confirm `https://api.exebox.dev/v1/docs` loads after `--pangolin`.
2. Dashboard → Organization → API Keys → create a key with site create/list permissions; copy once.
3. Note `pangolin_org_id` (organization settings / URL path).
4. Add to `secrets.yml`:

```yaml
pangolin_api_key: "<paste>"
pangolin_org_id: "<org id>"
```

## Run — workers (Newt)

```bash
./infra/scripts/bootstrap.sh --newt

# or
cd infra/ansible
ansible-playbook playbooks/newt.yml -i inventory/hosts.yml
```

Requires inventory + `pangolin_api_key` / `pangolin_org_id` in hubs `secrets.yml`. Playbook `include_vars` that file so workers receive the credentials.

### Newt role tasks

1. Assert API key + org id; assert `exebox_arch` is `amd64` or `arm64`
2. If `/etc/newt/newt.env` already has `NEWT_ID` / `NEWT_SECRET`, reuse them (idempotent)
3. Else list sites via Integration API; fail if a same-named site exists without local creds (CE does not re-expose the secret)
4. Else `PUT /v1/org/{orgId}/site` `{ name: <hostname>, type: newt }` and capture `newtId` + `secret`
5. Download `newt_linux_{amd64|arm64}` from GitHub releases → `/usr/local/bin/newt-<ver>` + symlink `newt`
6. Template `/etc/newt/newt.env` (0600) and systemd unit; enable/start; assert `active`

Defaults: [`roles/newt/defaults/main.yml`](../../infra/ansible/roles/newt/defaults/main.yml) (`newt_version` **1.16.0**, endpoints, asset map). Bump Newt together with Pangolin/Gerbil pins ([OVERVIEW.md](OVERVIEW.md#version-matrix-pin-together)).

Site name = inventory hostname. Newt sites are required before Incus remotes (`--incus`). Public raw TCP resources for Incus are created by the `incus` role, not Newt.
