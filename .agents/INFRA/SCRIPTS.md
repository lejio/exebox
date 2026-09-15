# Infra — scripts

## `infra/scripts/bootstrap.sh`

Phase 1 orchestrator: Terraform → generated inventory → Ansible. Also exposes single-stage flags for Phases 2–4.

Tests: [`tests/scripts/bootstrap/`](../../tests/scripts/bootstrap/) via `./tests/run.sh scripts` (see [TESTS.md](../../TESTS.md)).

```
ROOT/   # or $EXEBOX_ROOT when set (used by unit tests)
  infra/terraform/   # TF_DIR
  infra/ansible/     # ANSIBLE_DIR
```

`EXEBOX_ROOT` overrides the resolved repo root so tests can point at a fixture tree without touching real `terraform.tfvars` / secrets.

### Modes

| Invocation | Behavior |
|------------|----------|
| (default) | `terraform apply -auto-approve` then `ansible-playbook site.yml` |
| `--plan` | `terraform plan` only |
| `--tf-only` | `terraform apply -auto-approve` only |
| `--ansible-only` | Ansible `site.yml` only (requires existing `inventory/hosts.yml`) |
| `--pangolin` | Ansible `pangolin.yml` only (hubs; requires inventory + `inventory/group_vars/hubs/secrets.yml`) |
| `--newt` | Ansible `newt.yml` only (workers; requires inventory + `pangolin_api_key` / `pangolin_org_id` in hubs secrets) |
| `--incus` | Ansible `incus.yml` only (workers; requires inventory + API secrets; generates `incus-client` cert if missing) |
| `--dashboard` | Ansible `exebox_web.yml` only (hubs; requires inventory + API secrets + Incus client cert) |

Extra args after `--` (or bare unrecognized args) pass through to Terraform.

Empty extra-arg lists are handled explicitly so macOS bash 3.2 + `set -u` does not treat `"${TF_ARGS[@]}"` as unbound.

### Prerequisites

- `terraform` and/or `ansible-playbook` on PATH (checked per mode)
- `infra/terraform/terraform.tfvars` must exist before any TF run (copy from `terraform.tfvars.example`)
- Creates `infra/terraform/secrets/` if missing
- Ansible requires `infra/ansible/inventory/hosts.yml` with at least one `ansible_host` (warns if none)

### Flow details

- Always runs `terraform init -upgrade` before plan/apply (provider refresh each bootstrap)
- Apply uses `-auto-approve` (no confirmation prompt)
- Ansible: `ansible-playbook playbooks/site.yml -i inventory/hosts.yml` from `infra/ansible/`

### Typical usage

```bash
./infra/scripts/bootstrap.sh                 # full Phase 1
./infra/scripts/bootstrap.sh --ansible-only  # OS config only (reimage / config change)
./infra/scripts/bootstrap.sh --plan          # dry-run TF
./infra/scripts/bootstrap.sh --pangolin      # Phase 2 Pangolin on hubs
./infra/scripts/bootstrap.sh --newt          # Phase 2 Newt on workers (needs API key)
./infra/scripts/bootstrap.sh --incus         # Phase 3 Incus on workers (needs API key + Newt)
./infra/scripts/bootstrap.sh --dashboard     # Phase 4 web dashboard on hub (app.exebox.dev)
```

## `infra/scripts/deploy.sh`

Full stack orchestrator: runs every bootstrap stage in order (Phase 1 → Pangolin → Newt → Incus → dashboard).

Tests: [`tests/scripts/deploy/`](../../tests/scripts/deploy/) via `./tests/run.sh scripts`.

```bash
./infra/scripts/deploy.sh                 # all stages; pauses after Pangolin if API key missing
./infra/scripts/deploy.sh --yes           # non-interactive (fail if API secrets missing)
./infra/scripts/deploy.sh --from newt     # resume after API key is in secrets.yml
./infra/scripts/deploy.sh --from dashboard
```

| Flag | Behavior |
|------|----------|
| (default) | `bootstrap.sh` → `--pangolin` → wait for API secrets if needed → `--newt` → `--incus` → `--dashboard` |
| `--yes` / `-y` | Do not prompt; exit 1 if `pangolin_api_key` / `pangolin_org_id` are missing after Pangolin |
| `--from STAGE` | Resume from `site` \| `pangolin` \| `newt` \| `incus` \| `dashboard` |
| `--` extra args | Forwarded to Terraform on the `site` stage only |

After Pangolin, Newt/Incus/dashboard need an Organization Integration API key in `inventory/group_vars/hubs/secrets.yml` (see [PANGOLIN/ANSIBLE.md](../PANGOLIN/ANSIBLE.md)). If those keys are already present, deploy continues without pausing.

## `infra/scripts/restart-pangolin-stack.sh`

Safe hub restart for Gerbil + Traefik (`network_mode: service:gerbil`). Installed to `/usr/local/bin/restart-pangolin-stack` by the Pangolin role.

```bash
sudo /usr/local/bin/restart-pangolin-stack
# never: docker restart gerbil
```

## `infra/scripts/check-incus-remotes.sh`

Hub mTLS probe of each Incus remote in `/etc/exebox/incus-workers.json`. Installed with `check-incus-remotes.timer` by the dashboard role (every 2 minutes). Logs: `/var/log/exebox/incus-remotes.log`.
