# Infra — overview (Phase 1)

Terraform declares / imports cloud hosts **or** lists bring-your-own IPs, writes Ansible inventory, then Ansible applies base OS config. Orchestrated by `infra/scripts/bootstrap.sh`.

## Layout

```
infra/
  terraform/     # inventory + optional cloud create modules
  ansible/       # base OS config (SSH, firewall, hostnames, virt probe)
  scripts/       # bootstrap.sh — apply TF → inventory → Ansible
```

Stage docs: [TERRAFORM.md](TERRAFORM.md) · [ANSIBLE.md](ANSIBLE.md) · [SCRIPTS.md](SCRIPTS.md)

Offline tests: [`./tests/run.sh`](../../tests/run.sh) — catalog in [TESTS.md](../../TESTS.md).

## Host fleet

| Source | Role | Notes |
|--------|------|-------|
| `static_hosts` (recommended day-0) | `hub` / `worker` / `utility` | Existing SSH-able machines by IP — no cloud API |
| `enable_contabo` | `worker` | Optional Contabo VDS create |
| `enable_oci_a` / `enable_oci_b` | `worker` | Optional OCI Ampere create (`oci_host` module) |
| `enable_ionos_cloud` | `hub` / `utility` | Optional Ionos Cloud **data** lookup (not create) |

Roles are strings: `hub` | `worker` | `utility`.

**UI-added hosts** (dashboard Add Server) are **not** Terraform `static_hosts`. They live in the hub fleet registry `/etc/exebox/fleet/hosts.json` and are bootstrapped by `exebox-provisioner` — see [WEB/PROVISIONER.md](../WEB/PROVISIONER.md). TF only owns hosts listed via enable flags or `static_hosts`.

## `/etc/exebox` contract

Written by cloud-init and reinforced by Ansible:

| Path | Meaning |
|------|---------|
| `/etc/exebox/role` | `hub` / `worker` / `utility` |
| `/etc/exebox/hostname` | Inventory hostname |
| `/etc/exebox/arch` | `amd64` / `arm64` (or fact) |
| `/etc/exebox/kvm` | `yes` / `no` — `/dev/kvm` present |
| `/etc/exebox/virt_flags` | `yes` / `no` — CPU `svm`/`vmx` |
| `/etc/exebox/incus/*` | Worker Incus remote metadata (Phase 3; see [INCUS](../INCUS/OVERVIEW.md)) |

## Naming conventions

- Host display names: `exebox-<provider-or-role>[-suffix]` (examples: `exebox-hub`, `exebox-worker-1`)
- Admin user default: `exebox`
- Cloud-init FQDN: `${hostname}.exebox.local`
- Inventory host vars: `exebox_role`, `exebox_arch`, `exebox_admin_user`

## Secrets and gitignore

Never commit:

- `infra/terraform/terraform.tfvars`
- `infra/terraform/secrets/` (OCI API PEMs; keep `.gitkeep` only)
- `infra/ansible/inventory/group_vars/hubs/secrets.yml`
- `infra/ansible/inventory/group_vars/hubs/incus-client/*` (except README / `.gitkeep`)
- `*.pem` / `*.key`
- Generated `infra/ansible/inventory/hosts.yml`

Setup: copy `terraform.tfvars.example` → `terraform.tfvars`; place OCI keys under `secrets/` only if enabling OCI modules.

## Pipeline

```
bootstrap.sh / deploy.sh
  → terraform init -upgrade
  → terraform apply -auto-approve   # also writes ansible/inventory/hosts.yml
  → ansible-playbook playbooks/site.yml
```

`deploy.sh` continues with `--pangolin` → `--newt` → `--incus` → `--dashboard` (see [SCRIPTS.md](SCRIPTS.md)).

Hosts with empty/null IP are dropped from inventory.
