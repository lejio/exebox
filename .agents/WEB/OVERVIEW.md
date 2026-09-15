# Web dashboard — overview

Next.js ops dashboard for the Exebox sandbox pool. Hosted on the Pangolin hub as **`app.<base-domain>`**, behind Pangolin SSO (Badger). Stage docs: [ANSIBLE.md](ANSIBLE.md). Design: [`web/DESIGN.md`](../../web/DESIGN.md).

## Host

| Role | Component |
|------|-----------|
| `hub` | Next.js (`exebox-web` systemd) on port `3080` + `exebox-provisioner` |

Workers are not involved in serving the UI. The BFF talks to each worker’s Incus HTTPS API through Pangolin raw TCP remotes (see [INCUS/OVERVIEW.md](../INCUS/OVERVIEW.md)).

## Domains

| Purpose | Hostname |
|---------|----------|
| Marketing (public) | `<base>` / `www.<base>` — **Vercel** ([SITE.md](SITE.md)) |
| Docs | `docs.<base>` — Fumadocs in [`docs/`](../../docs/); sandbox via `exebox deploy` today, Vercel later ([SITE.md](SITE.md)) |
| Dashboard UI | `app.<base>` (Pangolin SSO) |
| Agent API | `agent.<base>` (Bearer API key; no SSO) |
| Auth / IdP | `pangolin.<base>` (SSO redirect) |

DNS: apex / `www` → Vercel; `docs` / `app` / `agent` / `pangolin` / `api` / `*` → hub.

## App shell & routes

Collapsible left sidebar (icons-only when collapsed; `localStorage.sidebarCollapsed`). Full viewport height (`sticky` + `h-svh`). Collapse control in the header; theme toggle at the bottom. When collapsed, nav links are square (`h-9 w-9`) with centered icons (no label gap) so hover/active backgrounds frame the glyph. Grouped nav (served on **`app.<base>`** only; apex rewrites to the marketing site):

| Group | Route | Content |
|-------|-------|---------|
| Compute | `/` | Overview — pool totals (`poolTotals`) |
| Compute | `/machines` | Workers table + Add/Edit |
| Compute | `/environments` | Active Incus instances (purge one / purge all) |
| Organization | `/groups` | Compute groups CRUD + machine assign |
| Organization | `/members` | Org users + Pangolin invite |
| Organization | `/activity` | Hub audit events (groups, workers, jobs, mail) |
| Settings | `/settings/mail` | Third-party mail (Resend) for invites |

**Apex marketing:** Production landing is the Vercel app in [`site/`](../../site/) ([SITE.md](SITE.md)). Hub `web/` keeps `/site` as a local preview; middleware still rewrites an accidental apex Host on the hub to that preview. Dashboard routes live under `web/src/app/(app)/`.

Theme toggle lives at the bottom of the sidebar; collapse/expand is in the header. Group filter (All / Ungrouped / named group) filters Overview, Machines, and Environments.

## Data sources

| UI need | Source |
|---------|--------|
| Worker list / online | `INCUS_WORKERS` remotes + Incus reachability |
| Worker display name / notes / enabled / groupId | Hub SQLite via provisioner (`GET /workers/settings`); JSON file fallback for local |
| Compute groups | Hub SQLite via provisioner |
| Usage history (sparklines) | Hub SQLite `usage_samples` (SSE posts samples; `GET /metrics/history` hydrates) |
| Audit / activity | Hub SQLite `events` via `GET /events` |
| Mail provider | `/etc/exebox/mail.json` via provisioner (0600); Resend HTTP from BFF |
| Members / invites | Pangolin Integration API (`PANGOLIN_*` in `web.env`) |
| RAM / CPU | Incus `GET /1.0/resources` |
| SSD | Incus `GET /1.0/storage-pools/{name}/resources` (`default` pool; list pools to resolve name) |
| Active environments | Hub SQLite `environments` (`name` alias + `instance_id`) ∩ live Running/Ready; warm stock never registered; UI shows alias, RAM + uptime from `started_at`; **Purge** force-stops + deletes Incus (like `exebox down`) and drops the registry row |
| Live updates | Browser `EventSource` → `/api/stream` (SSE, ~2s poll) |

mTLS identity: hub copies of `exebox-web.crt` / `exebox-web.key` under `/etc/exebox/incus-client/`.

Worker status dots: green = online, red = offline, muted = paused/`enabled: false` (no text label). **Overview** sums vCPU / RAM / SSD across **enabled** workers in the selected group (`poolTotals`). Theme: Sun/Moon toggle; `localStorage.theme` + `html.dark`. Brand: sidebar **mark + ExeBox** (black mark in light, white in dark); tab icon always uses the black (light-mode) mark. Typography: IBM Plex Mono as primary (see [`web/DESIGN.md`](../../web/DESIGN.md)).

## On-disk (hub)

```
/opt/exebox/web/              # Next.js build (bind-mounted into container)
/opt/exebox/provisioner/      # Add Server job runner + SQLite owner
/opt/exebox/docker-compose.yml
/var/lib/exebox/exebox.db     # SQLite (groups, worker overlays, usage, events, environments)
/etc/exebox/web.env           # PORT, INCUS_*, EXEBOX_*, PANGOLIN_*
/etc/exebox/incus-workers.json
/etc/exebox/agent-api-keys    # sha256 hashes for Agent API (0640)
/root/exebox-agent-api-key    # plaintext Agent API key (once; 0600)
/etc/exebox/worker-settings.json  # legacy; one-time migrate → *.migrated
/etc/exebox/compute-groups.json   # legacy; one-time migrate → *.migrated
/etc/exebox/mail.json             # mail provider (mode 0600)
/etc/exebox/fleet/hosts.json  # UI-added hosts (merged into workers JSON)
/etc/exebox/incus-client/     # client cert + key
/run/exebox/provisioner.sock  # provisioner ↔ BFF
```

Container `exebox-web` joins Docker network `pangolin` (with Gerbil/Traefik) and mounts the provisioner socket + agent API keys file.

## Agent API

Sandbox create / list / exec / delete for coding agents: [AGENT_API.md](AGENT_API.md) (`https://agent.<base>/api/v1`).

## Members invites

1. Dashboard **Members** → BFF `POST /api/members/invite`
2. BFF calls Pangolin `POST /org/{orgId}/create-invite` with `sendEmail: false`
3. If `/etc/exebox/mail.json` has provider `resend`, BFF sends Exebox invite email via Resend HTTP (not Pangolin SMTP)
4. UI always shows a copyable `inviteLink` (`https://pangolin.exebox.dev/invite?…`)
5. Invitee accepts in Pangolin; Badger gates `app.exebox.dev`

API key needs `inviteUser`, `listInvitations`, `listUsers`, `listRoles`, `setResourceRoles` (plus existing site/resource perms). See `secrets.yml.example`.

## Add Server

Dashboard **Add** control (shadcn Dialog) → BFF → hub provisioner. See [PROVISIONER.md](PROVISIONER.md). Providers: Custom / SSH, Bare metal, Contabo, OCI, GCP, AWS, Azure. Onboarding for workers: base → Newt → Incus → merge workers JSON (isolated `--limit`).

## Edit worker

Dashboard **Edit** on a worker row → BFF `PATCH /api/workers/:name` → provisioner `PATCH /workers/:name`. Editable fields:

| Field | Effect |
|-------|--------|
| Display name (`label`) | Shown in the workers list; inventory hostname stays the key |
| Notes | Optional operator notes under the name |
| Enabled | When off, skip Incus polling and exclude from Pool totals |
| Group | Optional compute group id |

**Remove worker:** pencil opens edit → **Remove worker** → retype inventory hostname → BFF `DELETE /api/workers/:name`. Drops the host from `incus-workers.json` + settings. Fleet-owned hosts are also removed from the fleet registry (proxy port freed). Does not destroy the VM.

The worker **name** in the list is not a link (reserved for future per-machine pages); use the pencil to edit.

## Pangolin resource

HTTP resource `exebox-app`, subdomain `app`, target = **local site** → `exebox-web:3080` (Docker DNS). Org users are granted access; the **Member** role (or first non-admin role) is also granted so invitees get SSO without re-running Ansible. Pangolin flag `disable_user_create_org: true`.

HTTP resource `exebox-agent`, subdomain `agent`, same target, **SSO disabled** — Agent Sandbox API (`/api/v1/*`) authenticates with Bearer keys. See [AGENT_API.md](AGENT_API.md).

Per-sandbox **guest HTTPS** resources (`guest-<alias>`, subdomain `<alias>`, SSO off → guest `:80` on the worker Newt site) are created at runtime by the CLI / Agent API, not by Ansible. See [INCUS/OVERVIEW.md](../INCUS/OVERVIEW.md#guest-https-httpsnameexeboxdev). Reserved guest subdomains include `app`, `agent`, `api`, `pangolin`, `www` (`docs` is allowed — public docs sandbox).

`--dashboard` creates a Pangolin local site named after the hub inventory hostname when none exists yet, and installs `exebox-provisioner`.
