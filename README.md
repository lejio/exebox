# Exebox

Self-hosted exe.dev-style sandbox pool.

**Phase 1:** Terraform inventory + Ansible bootstrap (bring-your-own hosts via `static_hosts`; optional Contabo / OCI create modules).

**Phase 2:** Pangolin on the hub + Newt on workers.

**Phase 3:** Incus on workers (sandbox HTTPS API for the dashboard).

**Phase 4:** Ops dashboard on the hub (`app.<your-domain>`).

**Marketing:** Public landing at apex (`exebox.dev`) via Vercel (`site/`); docs at `docs.<your-domain>` (Fumadocs in `docs/`, sandbox via `exebox deploy`; Vercel later).

**Phase 5:** `exebox` CLI — create Incus VMs (KVM) or system containers (no KVM) from your laptop and SSH as `<name>.<your-domain>`.

## Layout

```
infra/
  terraform/     # inventory generation + optional cloud create modules
  ansible/       # base OS config + Pangolin hub role
  scripts/       # bootstrap.sh — apply TF → inventory → Ansible
web/             # Next.js dashboard (see web/DESIGN.md)
site/            # Vercel marketing landing (apex)
docs/            # Fumadocs docs (sandbox deploy → docs.<domain>; Vercel later)
cli/             # Rust exebox CLI (see .agents/CLI/OVERVIEW.md)
local/           # Docker simulation (mock Incus + optional Pangolin hub)
```

## Prerequisites

- [Terraform](https://developer.hashicorp.com/terraform/install) >= 1.5
- Ansible (`brew install ansible` or `pipx install ansible`)
- [Rust](https://rustup.rs/) (`rustc` / `cargo`) for the CLI
- [Docker](https://docs.docker.com/get-docker/) + Compose v2 for local simulation
- [pre-commit](https://pre-commit.com/) for local git hooks (optional but recommended)

## Local simulation (before prod)

Run the dashboard against mock Incus workers (and optionally a real Pangolin hub stack) without touching cloud hosts:

```bash
./local/up.sh                 # http://localhost:3000 — 3 workers + seeded VMs
./local/up.sh --with-hub      # also https://app.exebox.local (self-signed)
./local/down.sh
```

Details: [`local/README.md`](local/README.md) · [`.agents/LOCAL/OVERVIEW.md`](.agents/LOCAL/OVERVIEW.md).

## Git hooks

```bash
brew install pre-commit   # or: pipx install pre-commit
pre-commit install        # installs pre-commit + pre-push (see .pre-commit-config.yaml)
```

- **pre-commit:** hygiene, private-key scan, block secret/generated paths, `terraform fmt`
- **pre-push:** `terraform validate`, web lint + typecheck when `web/` changes

Details: [`.agents/DEV.md`](.agents/DEV.md).

## Credentials

Copy the example tfvars and fill in secrets (never commit real values):

```bash
cp infra/terraform/terraform.tfvars.example infra/terraform/terraform.tfvars
mkdir -p infra/terraform/secrets
# only needed if you enable optional OCI modules: place API keys under secrets/
```

| Path | What you need |
|------|----------------|
| **`static_hosts` (recommended)** | SSH-reachable hub IP (and optional seed workers). No cloud API keys. |
| **OCI A / B** (optional) | Tenancy OCID, user OCID, fingerprint, API private key — only if `enable_oci_* = true` |
| **Contabo** (optional) | OAuth2 client id/secret + API user/password — only if `enable_contabo = true` |
| **Ionos Cloud** (optional) | API token — only if `enable_ionos_cloud = true` for Cloud Compute lookups |

Cloud create credentials for **dashboard Add Server** (Contabo, OCI, …) live on the hub under `/etc/exebox/provisioner/providers/` after Phase 4 — separate from Terraform.

## Bootstrap

Day-0: put at least one `hub` in `static_hosts`, then:

```bash
# Full stack (Phases 1–4): site → Pangolin → Newt → Incus → dashboard
# Pauses after Pangolin if pangolin_api_key / pangolin_org_id are not in secrets.yml yet
./infra/scripts/deploy.sh
./infra/scripts/deploy.sh --from newt   # resume after pasting the API key

# Phase 1 only: terraform apply + generate inventory + ansible site.yml
./infra/scripts/bootstrap.sh

# Re-run OS config only (after reimage or config change)
./infra/scripts/bootstrap.sh --ansible-only

# Plan only
./infra/scripts/bootstrap.sh --plan

# Phase 2: Pangolin on hubs (needs DNS + inventory/group_vars/hubs/secrets.yml)
./infra/scripts/bootstrap.sh --pangolin

# Phase 2: Newt on workers (needs Integration API key in secrets.yml)
./infra/scripts/bootstrap.sh --newt

# Phase 3: Incus on workers (needs Newt + API key; publishes raw TCP remotes)
./infra/scripts/bootstrap.sh --incus

# Phase 4: ops dashboard + Agent API on hub
./infra/scripts/bootstrap.sh --dashboard
```

After the dashboard is up, add workers from **Add Server** (Custom/SSH, Contabo, OCI, …). Those hosts are fleet-owned on the hub — not Terraform `static_hosts`.

Pangolin DNS and secrets: see [`.agents/PANGOLIN/OVERVIEW.md`](.agents/PANGOLIN/OVERVIEW.md).

Incus dashboard API contract: see [`.agents/INCUS/OVERVIEW.md`](.agents/INCUS/OVERVIEW.md).

Web dashboard deploy: see [`.agents/WEB/OVERVIEW.md`](.agents/WEB/OVERVIEW.md).

**Agent API** (coding agents, Bearer token): `https://agent.<your-domain>/api/v1` — see [`.agents/WEB/AGENT_API.md`](.agents/WEB/AGENT_API.md). Key is written once to `/root/exebox-agent-api-key` on the hub.

## CLI (Phase 5)

```bash
cargo install --path cli
exebox init                 # from repo root (reads inventory + client cert)
./infra/scripts/bootstrap.sh --incus   # once after pull (images remote + exebox profile)
exebox up mybox
ssh ubuntu@mybox.exebox.dev # or: exebox ssh mybox
exebox execute -n mybox -- python3 -c 'print(2+2)'
exebox execute -- python3 -c 'print(2+2)'   # ephemeral one-shot
exebox save mybox --as mybase
exebox up other --from mybase
exebox down mybox
```

Details: [`.agents/CLI/OVERVIEW.md`](.agents/CLI/OVERVIEW.md). With Pangolin API credentials in config (`exebox init` reads hubs `secrets.yml`), `https://mybox.exebox.dev` is routed to the guest’s `:80` (SSO off). Serve something on that port inside the sandbox.

## Host roles

| Role | Purpose |
|------|---------|
| `hub` | Pangolin + Gerbil + Traefik + ops dashboard + provisioner |
| `worker` | Newt + Incus (sandboxes) |
| `utility` | Optional non-worker host (inventory only under `exebox`) |

Seed the hub (and optionally one worker) via `static_hosts` or optional TF create modules. Grow the worker pool from the dashboard.

## Optional Contabo / OCI via Terraform

Cloud create modules stay in-tree but default **off**. To use them, set the matching `enable_*` flag and credentials in `terraform.tfvars`, then `./infra/scripts/bootstrap.sh --plan`.

If a Contabo VDS already exists and you want TF to adopt it:

```bash
cd infra/terraform
terraform import 'contabo_instance.worker' '<instance-id>'
```

Ionos Cloud servers are **lookup-only** (`data` sources). Prefer `static_hosts` for classic VPS; set `enable_ionos_cloud = true` and IDs in tfvars only for Cloud API lookups.
