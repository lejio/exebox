#!/usr/bin/env bash
# Fail if staged/passed paths look like secrets or generated inventory.
set -euo pipefail

blocked=0

is_blocked() {
  local f="$1"
  case "$f" in
    infra/terraform/terraform.tfvars) return 0 ;;
    infra/terraform/secrets/*)
      [[ "$(basename "$f")" == ".gitkeep" ]] && return 1
      return 0
      ;;
    infra/ansible/inventory/group_vars/hubs/secrets.yml) return 0 ;;
    infra/ansible/inventory/group_vars/hubs/incus-client/*)
      base="$(basename "$f")"
      [[ "$base" == ".gitkeep" || "$base" == "README.md" ]] && return 1
      return 0
      ;;
    infra/ansible/inventory/hosts.yml) return 0 ;;
    local/certs/*)
      [[ "$(basename "$f")" == ".gitkeep" ]] && return 1
      return 0
      ;;
    local/pangolin/config/config.yml) return 0 ;;
    local/pangolin/config/key) return 0 ;;
    *.pem|*.key) return 0 ;;
    *.crt)
      case "$f" in
        infra/ansible/inventory/group_vars/hubs/incus-client/*) return 0 ;;
        local/certs/*) return 0 ;;
        *) return 1 ;;
      esac
      ;;
    *) return 1 ;;
  esac
}

for f in "$@"; do
  if is_blocked "$f"; then
    echo "error: refusing to commit secret/generated path: $f" >&2
    blocked=1
  fi
done

if [[ "$blocked" -ne 0 ]]; then
  cat >&2 <<'EOF'

These paths must stay local (see .gitignore / AGENTS.md):
  infra/terraform/terraform.tfvars
  infra/terraform/secrets/*   (except .gitkeep)
  infra/ansible/inventory/group_vars/hubs/secrets.yml
  infra/ansible/inventory/group_vars/hubs/incus-client/*  (except README/.gitkeep)
  infra/ansible/inventory/hosts.yml   (Terraform-generated)
  local/certs/*   (except .gitkeep)
  local/pangolin/config/config.yml / key
  *.pem / *.key
EOF
  exit 1
fi
