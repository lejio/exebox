# Dev tooling — git hooks

Pre-commit / pre-push use the [pre-commit](https://pre-commit.com/) framework (`.pre-commit-config.yaml`).

## Install

```bash
brew install pre-commit   # or: pipx install pre-commit
pre-commit install        # installs both stages via default_install_hook_types
```

Requires on PATH: `terraform`, and for web push checks `node`/`npm` with `web/node_modules` present (`cd web && npm ci`).

## Stages

| Stage | Checks |
|-------|--------|
| **pre-commit** | trailing whitespace / EOF / YAML / merge conflicts / large files / private keys; **forbid secret paths**; `terraform fmt -check` |

`detect-private-key` matches contiguous PEM armor tokens (e.g. `BEGIN` + space + `PRIVATE KEY`). Test fixtures that write placeholder PEMs must build that armor via shell expansion (see `tests/terraform/test_validate.sh`) so the source file itself does not trip the hook.
| **pre-push** | same forbid-secrets; `terraform validate` (init `-backend=false`); `web` eslint + `tsc` when `web/` changes |

Forbidden paths (must stay local): `infra/terraform/terraform.tfvars`, `infra/terraform/secrets/*` (except `.gitkeep`), `infra/ansible/inventory/group_vars/hubs/secrets.yml`, generated `infra/ansible/inventory/hosts.yml`, `*.pem` / `*.key`.

Scripts: `scripts/git-hooks/forbid-secrets.sh`, `scripts/git-hooks/web-check.sh`.

## Manual runs

```bash
pre-commit run --all-files
pre-commit run --all-files --hook-stage pre-push
```
