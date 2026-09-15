# Pangolin — overview

Identity-aware VPN / tunneled reverse proxy ([fosrl/pangolin](https://github.com/fosrl/pangolin)) on the hub host, with Newt site connectors on workers. Stage docs: [ANSIBLE.md](ANSIBLE.md).

## Hosts

| Role | Component |
|------|-----------|
| `hub` | Pangolin + Gerbil + Traefik (+ ops dashboard / provisioner after Phase 4) |
| `worker` | Newt tunnel (inventory, TF-optional, or fleet Add Server) |

Hub install root: `/opt/pangolin`. Edition: Community (SQLite). Gerbil tunneling: on. SMTP / CrowdSec / MaxMind: off (dashboard invites use Exebox Resend mail, not Pangolin SMTP). Integration API: on (`api.<base-domain>`). Feature flags include `disable_signup_without_invite: true` and `disable_user_create_org: true` (invitees cannot spawn orgs).

Dashboard member invites: Pangolin `create-invite` (`sendEmail: false`) supplies the invite link; Exebox emails it when Mail is configured (see [WEB/OVERVIEW.md](../WEB/OVERVIEW.md)).

`utility` hosts are not Newt sites by default.

## Domains

| Purpose | Hostname |
|---------|----------|
| Base domain | your domain (e.g. `exebox.dev`) |
| Pangolin UI | `pangolin.<base>` |
| Integration API | `api.<base>` |
| Exebox ops dashboard | `app.<base>` (Phase 4; see [WEB/OVERVIEW.md](../WEB/OVERVIEW.md)) |
| Exebox Agent API | `agent.<base>` (Bearer keys; no SSO — see [WEB/AGENT_API.md](../WEB/AGENT_API.md)) |
| Sandbox guest HTTPS | `<name>.<base>` (per-env HTTP resource; SSO off — see [INCUS/OVERVIEW.md](../INCUS/OVERVIEW.md#guest-https-httpsnameexeboxdev)) |
| Let’s Encrypt email | set in hub Ansible vars / Pangolin config |

Swagger UI: `https://api.<base>/v1/docs` (bare `https://api.<base>/` redirects there). Health: `https://api.<base>/v1`. Common routes: [docs.pangolin.net/manage/common-api-routes](https://docs.pangolin.net/manage/common-api-routes).

## DNS prerequisite

At the DNS host for your base domain, create A records pointing at the hub public IP (from inventory):

| Name | Type | Value |
|------|------|-------|
| `@` / apex | A/CNAME | **Vercel** (marketing `site/`; not the hub) |
| `www` | CNAME | Vercel |
| `docs` | CNAME | Vercel (when docs ship) |
| `pangolin` | A | hub public IP |
| `api` | A | hub public IP (or covered by `*`) |
| `*` | A | hub public IP |

Without hub records for `pangolin` / `api` / `*`, Traefik cannot issue certificates and the dashboard / Integration API will not load. Apex is intentionally off-hub.

### Wildcard TLS (guest HTTPS)

Default ACME is **HTTP-01** (one Let’s Encrypt cert per hostname). That works for `pangolin.` / `app.` / `api.`, but each new sandbox subdomain waits on a new cert (and may show a browser TLS warning until it succeeds).

For `https://<name>.exebox.dev` at scale, switch to **DNS-01** + `prefer_wildcard_cert` so Traefik holds `*.exebox.dev`:

1. Put in hubs `secrets.yml` (see `secrets.yml.example`):

```yaml
pangolin_acme_challenge: dns
pangolin_acme_dns_provider: cloudflare
pangolin_acme_dns_env:
  CLOUDFLARE_DNS_API_TOKEN: "…"   # Zone:DNS:Edit (+ Zone:Read) on exebox.dev
```

Keep the `*` A record **DNS-only** (grey cloud), not proxied. Token: Cloudflare dashboard → My Profile → API Tokens → Create Token (or custom with Zone DNS Edit on `exebox.dev`).

2. `./infra/scripts/bootstrap.sh --pangolin`
3. If old HTTP-01 certs stick: `sudo rm /opt/pangolin/config/letsencrypt/acme.json` then `docker compose up -d` in `/opt/pangolin`
4. Confirm Traefik logs / `acme.json` show `*.exebox.dev`

Pangolin upstream: [wildcard domains](https://docs.pangolin.net/self-host/advanced/wild-card-domains).

## Ports (UFW on hub)

| Port | Proto | Use |
|------|-------|-----|
| 80 | TCP | HTTP / ACME |
| 443 | TCP | HTTPS dashboard + Integration API + resources |
| 51820 | UDP | Gerbil site tunnels (Newt) |
| 21820 | UDP | Gerbil client tunnels |
| 9443–9445 | TCP | Raw TCP remotes for worker Incus HTTPS APIs (see [INCUS](../INCUS/OVERVIEW.md)); not 8443 (Gerbil SNI) |

SSH remains allowed from Phase 1 `base` role. Workers need **no** inbound Pangolin ports — Newt dials out.

## On-disk layout (hub)

```
/opt/pangolin/
  docker-compose.yml
  config/
    config.yml
    db/                 # SQLite (created at runtime)
    letsencrypt/        # ACME storage
    key                 # Gerbil key (created at runtime)
    traefik/
      traefik_config.yml
      dynamic_config.yml
      logs/
```

## On-disk layout (workers — Newt)

```
/usr/local/bin/newt          # symlink → newt-<version>
/usr/local/bin/newt-<ver>    # binary from GitHub releases
/etc/newt/newt.env           # mode 0600: PANGOLIN_ENDPOINT, NEWT_ID, NEWT_SECRET
/etc/systemd/system/newt.service
```

## Secrets

Gitignored [`infra/ansible/inventory/group_vars/hubs/secrets.yml`](../../infra/ansible/inventory/group_vars/hubs/secrets.yml) (loaded for hubs automatically; Newt playbook `include_vars` so workers see the same file):

| Variable | Used by | How to set |
|----------|---------|------------|
| `pangolin_server_secret` | hub stack | `openssl rand -hex 32` |
| `pangolin_api_key` | `--newt` / agent API | Dashboard → Organization → API Keys |
| `pangolin_org_id` | `--newt` / agent API | Org settings / URL path |
| `pangolin_acme_challenge` | Traefik ACME | `http` (default) or `dns` for wildcard |
| `pangolin_acme_dns_provider` | Traefik | lego code e.g. `cloudflare`, `ionos` |
| `pangolin_acme_dns_env` | Traefik container env | e.g. `CLOUDFLARE_DNS_API_TOKEN` / `IONOS_API_KEY` |

Copy from `secrets.yml.example`. Never commit the real file.

## Stack

Docker Compose services: `pangolin`, `gerbil`, `traefik` (`network_mode: service:gerbil`). Manual layout matches [Pangolin Docker Compose docs](https://docs.pangolin.net/self-host/manual/docker-compose). Integration API listens on container port `3003`, exposed via Traefik at `api.exebox.dev` ([enable docs](https://docs.pangolin.net/self-host/advanced/integration-api)).

### Version matrix (pin together)

Bump Pangolin, Gerbil, and Newt in the same change. **Never** use `:latest` for Pangolin/Gerbil while Newt is pinned — silent floats break WireGuard and empty `app.exebox.dev` Machines/Environments while `exebox ls` (SSH) still works.

| Component | Ansible default | Notes |
|-----------|-----------------|-------|
| Pangolin | `fosrl/pangolin:1.21.0` | `roles/pangolin/defaults` |
| Gerbil | `fosrl/gerbil:1.4.3` | must match the Pangolin release you pin |
| Newt | `1.16.0` | `roles/newt/defaults` on every worker |
| Traefik | `traefik:v3.6` | shares Gerbil netns |

**Cloudflare / Gerbil `base_endpoint`:** If `pangolin.<base>` is orange-cloud (proxied), Newt resolves that name to Cloudflare and **UDP 21820 hole punch fails** (`Site last hole punch is too old`). Ansible sets `gerbil.base_endpoint` to the hub **public IP** (`ansible_host`), not the dashboard hostname. Keep `pangolin.` proxied for HTTPS if you want; WireGuard must target the origin IP (or a grey-cloud DNS name).

### Failure signature (Incus remotes dark)

| Symptom | Likely cause |
|---------|--------------|
| Machines all red / Environments empty; `exebox ls` still lists sandboxes | Newt↔Gerbil WireGuard data plane down (dashboard uses `https://gerbil:9443–9445`) |
| Newt: `SendMessageInterval timed out … newt/wg/get-config` + ICMP ping i/o timeout | Hole punch / WG never established |
| Cloudflare **521** on `pangolin.` / `app.` after `docker restart gerbil` | Traefik left on dead Gerbil netns |
| Pangolin: `Site last hole punch is too old` / Newt `get-config` timeout | `gerbil.base_endpoint` points at Cloudflare-proxied DNS; set to hub public IP |

Recovery:

1. Prefer `/usr/local/bin/restart-pangolin-stack` (or `./infra/scripts/restart-pangolin-stack.sh` on the hub) — never restart Gerbil alone.
2. After editing `config.yml` (`gerbil.base_endpoint`), recreate **pangolin** too (`docker compose up -d --force-recreate` in `/opt/pangolin`) so the control plane advertises the new UDP endpoint.
3. Align Newt: `./infra/scripts/bootstrap.sh --newt` after bumping `newt_version`.
4. Confirm UDP **51820** / **21820** on the hub and provider security lists; `base_endpoint` must be the hub **public IP** (or grey-cloud DNS), not a Cloudflare-proxied hostname.
5. Hub timer `check-incus-remotes.timer` logs to `/var/log/exebox/incus-remotes.log`; consecutive failures exit non-zero.
