#!/usr/bin/env bash
# Exebox bootstrap: Terraform → inventory → Ansible (Phase 1)
# Optional: --pangolin / --newt for Phase 2; --incus for worker Incus;
#           --dashboard for hub web app (app.exebox.dev)
set -euo pipefail

# EXEBOX_ROOT lets tests point at a fixture tree without touching real tfvars/secrets.
ROOT="${EXEBOX_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"
TF_DIR="$ROOT/infra/terraform"
ANSIBLE_DIR="$ROOT/infra/ansible"

MODE="all"
TF_ARGS=()

usage() {
  cat <<'EOF'
Usage: bootstrap.sh [--plan|--ansible-only|--tf-only|--pangolin|--newt|--incus|--dashboard] [-- -var 'k=v' ...]

  (default)       terraform apply + ansible (site.yml)
  --plan          terraform plan only
  --tf-only       terraform apply only
  --ansible-only  ansible-playbook site.yml only (requires inventory)
  --pangolin      ansible-playbook pangolin.yml only (hubs; requires inventory + secrets)
  --newt          ansible-playbook newt.yml only (workers; requires inventory + API secrets)
  --incus         ansible-playbook incus.yml only (workers; requires inventory + API secrets)
  --dashboard     ansible-playbook exebox_web.yml only (hubs; requires inventory + API secrets + Incus cert)
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --plan) MODE="plan"; shift ;;
    --tf-only) MODE="tf"; shift ;;
    --ansible-only) MODE="ansible"; shift ;;
    --pangolin) MODE="pangolin"; shift ;;
    --newt) MODE="newt"; shift ;;
    --incus) MODE="incus"; shift ;;
    --dashboard) MODE="dashboard"; shift ;;
    -h|--help) usage; exit 0 ;;
    --) shift; TF_ARGS+=("$@"); break ;;
    *) TF_ARGS+=("$1"); shift ;;
  esac
done

need() {
  command -v "$1" >/dev/null 2>&1 || {
    echo "error: missing dependency: $1" >&2
    exit 1
  }
}

run_terraform() {
  need terraform
  if [[ ! -f "$TF_DIR/terraform.tfvars" ]]; then
    echo "error: missing $TF_DIR/terraform.tfvars" >&2
    echo "copy terraform.tfvars.example and fill in credentials" >&2
    exit 1
  fi
  mkdir -p "$TF_DIR/secrets"
  pushd "$TF_DIR" >/dev/null
  terraform init -upgrade
  # bash 3.2 + set -u: empty "${TF_ARGS[@]}" is an unbound variable
  if [[ "$MODE" == "plan" ]]; then
    if [[ ${#TF_ARGS[@]} -eq 0 ]]; then
      terraform plan
    else
      terraform plan "${TF_ARGS[@]}"
    fi
  else
    if [[ ${#TF_ARGS[@]} -eq 0 ]]; then
      terraform apply -auto-approve
    else
      terraform apply -auto-approve "${TF_ARGS[@]}"
    fi
  fi
  popd >/dev/null
}

ensure_inventory() {
  local inv="$ANSIBLE_DIR/inventory/hosts.yml"
  if [[ ! -f "$inv" ]]; then
    echo "error: missing inventory $inv — run terraform apply first" >&2
    exit 1
  fi
  if ! grep -q 'ansible_host:' "$inv"; then
    echo "warning: inventory has no hosts with ansible_host — check TF outputs / static_hosts" >&2
  fi
}

HUB_SECRETS="$ANSIBLE_DIR/inventory/group_vars/hubs/secrets.yml"

ensure_pangolin_secrets() {
  if [[ ! -f "$HUB_SECRETS" ]]; then
    echo "error: missing $HUB_SECRETS" >&2
    echo "copy inventory/group_vars/hubs/secrets.yml.example → secrets.yml and set pangolin_server_secret" >&2
    exit 1
  fi
}

ensure_newt_api_secrets() {
  ensure_pangolin_secrets
  if ! grep -qE '^[[:space:]]*pangolin_api_key:' "$HUB_SECRETS"; then
    echo "error: pangolin_api_key missing in $HUB_SECRETS" >&2
    echo "create an Organization API key in the Pangolin dashboard and set pangolin_api_key + pangolin_org_id" >&2
    exit 1
  fi
  if ! grep -qE '^[[:space:]]*pangolin_org_id:' "$HUB_SECRETS"; then
    echo "error: pangolin_org_id missing in $HUB_SECRETS" >&2
    echo "set pangolin_org_id from the Pangolin organization (see secrets.yml.example)" >&2
    exit 1
  fi
}

run_ansible() {
  need ansible-playbook
  ensure_inventory
  pushd "$ANSIBLE_DIR" >/dev/null
  ansible-playbook playbooks/site.yml -i inventory/hosts.yml
  popd >/dev/null
}

run_pangolin() {
  need ansible-playbook
  ensure_inventory
  ensure_pangolin_secrets
  pushd "$ANSIBLE_DIR" >/dev/null
  ansible-playbook playbooks/pangolin.yml -i inventory/hosts.yml
  popd >/dev/null
}

run_newt() {
  need ansible-playbook
  ensure_inventory
  ensure_newt_api_secrets
  pushd "$ANSIBLE_DIR" >/dev/null
  ansible-playbook playbooks/newt.yml -i inventory/hosts.yml
  popd >/dev/null
}

run_incus() {
  need ansible-playbook
  ensure_inventory
  ensure_newt_api_secrets
  pushd "$ANSIBLE_DIR" >/dev/null
  ansible-playbook playbooks/incus.yml -i inventory/hosts.yml
  popd >/dev/null
}

run_dashboard() {
  need ansible-playbook
  ensure_inventory
  ensure_newt_api_secrets
  local cert="$ANSIBLE_DIR/inventory/group_vars/hubs/incus-client/exebox-web.crt"
  local key="$ANSIBLE_DIR/inventory/group_vars/hubs/incus-client/exebox-web.key"
  if [[ ! -f "$cert" || ! -f "$key" ]]; then
    echo "error: missing Incus client cert/key under inventory/group_vars/hubs/incus-client/" >&2
    echo "run ./infra/scripts/bootstrap.sh --incus first" >&2
    exit 1
  fi
  pushd "$ANSIBLE_DIR" >/dev/null
  ansible-playbook playbooks/exebox_web.yml -i inventory/hosts.yml
  popd >/dev/null
}

case "$MODE" in
  plan)
    run_terraform
    ;;
  tf)
    run_terraform
    ;;
  ansible)
    run_ansible
    ;;
  pangolin)
    run_pangolin
    ;;
  newt)
    run_newt
    ;;
  incus)
    run_incus
    ;;
  dashboard)
    run_dashboard
    ;;
  all)
    run_terraform
    run_ansible
    ;;
esac

echo "bootstrap complete (mode=$MODE)"
