#!/usr/bin/env bash
# Unit tests for infra/scripts/bootstrap.sh (PATH stubs; no real TF/Ansible).
set -euo pipefail

TESTS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
REPO_ROOT="$(cd "$TESTS_DIR/.." && pwd)"
BOOTSTRAP="$REPO_ROOT/infra/scripts/bootstrap.sh"

# shellcheck source=../../lib/assert.sh
source "$TESTS_DIR/lib/assert.sh"
# shellcheck source=../../lib/fixture_root.sh
source "$TESTS_DIR/lib/fixture_root.sh"

EXEBOX_ROOT=""
STUB_BIN=""
STUB_LOG=""
RUN_RC=0
RUN_OUT=""

run_bootstrap() {
  local out
  set +e
  out="$(EXEBOX_ROOT="$EXEBOX_ROOT" PATH="$STUB_BIN:$PATH" "$BOOTSTRAP" "$@" 2>&1)"
  RUN_RC=$?
  set -e
  RUN_OUT="$out"
}

setup_stubs() {
  STUB_BIN="$(mktemp -d "${TMPDIR:-/tmp}/exebox-stubs.XXXXXX")"
  STUB_LOG="$STUB_BIN/log"
  install_command_stubs "$STUB_BIN" "$STUB_LOG"
}

teardown() {
  [[ -n "${EXEBOX_ROOT:-}" && -d "${EXEBOX_ROOT:-}" ]] && rm -rf "$EXEBOX_ROOT"
  [[ -n "${STUB_BIN:-}" && -d "${STUB_BIN:-}" ]] && rm -rf "$STUB_BIN"
  EXEBOX_ROOT=""
  STUB_BIN=""
  STUB_LOG=""
}

# Wrapper so teardown always runs even when an assert fails under set -e.
with_fixture() {
  local fn="$1"
  setup_stubs
  EXEBOX_ROOT="$(make_fixture_root)"
  set +e
  "$fn"
  local rc=$?
  set -e
  teardown
  return "$rc"
}

test_help_exits_0() {
  run_bootstrap --help
  assert_exit 0 "$RUN_RC" "--help exit"
  assert_contains "$RUN_OUT" "Usage: bootstrap.sh" "--help usage"
}

test_missing_tfvars_plan() {
  run_bootstrap --plan
  assert_exit 1 "$RUN_RC" "missing tfvars exit"
  assert_contains "$RUN_OUT" "terraform.tfvars" "missing tfvars message"
  if [[ -s "$STUB_LOG" ]]; then
    ASSERT_FAIL=$((ASSERT_FAIL + 1))
    echo "FAIL: terraform stub was invoked despite missing tfvars" >&2
    echo "  log: $(cat "$STUB_LOG")" >&2
    return 1
  fi
  ASSERT_PASS=$((ASSERT_PASS + 1))
}

test_ansible_only_missing_inventory() {
  run_bootstrap --ansible-only
  assert_exit 1 "$RUN_RC" "ansible-only missing inventory exit"
  assert_contains "$RUN_OUT" "missing inventory" "ansible-only inventory error"
}

test_pangolin_missing_secrets() {
  fixture_with_inventory "$EXEBOX_ROOT"
  run_bootstrap --pangolin
  assert_exit 1 "$RUN_RC" "pangolin missing secrets exit"
  assert_contains "$RUN_OUT" "secrets.yml" "pangolin secrets error"
}

test_plan_invokes_terraform_plan() {
  fixture_with_tfvars "$EXEBOX_ROOT"
  run_bootstrap --plan
  assert_exit 0 "$RUN_RC" "--plan exit"
  local log
  log="$(cat "$STUB_LOG")"
  assert_contains "$log" "terraform init -upgrade" "plan runs init"
  assert_contains "$log" "terraform plan" "plan runs plan"
  if grep -q 'ansible-playbook' "$STUB_LOG"; then
    ASSERT_FAIL=$((ASSERT_FAIL + 1))
    echo "FAIL: --plan should not run ansible-playbook" >&2
    return 1
  fi
  ASSERT_PASS=$((ASSERT_PASS + 1))
}

test_tf_only_invokes_apply() {
  fixture_with_tfvars "$EXEBOX_ROOT"
  run_bootstrap --tf-only
  assert_exit 0 "$RUN_RC" "--tf-only exit"
  assert_contains "$(cat "$STUB_LOG")" "terraform apply -auto-approve" "tf-only apply"
  if grep -q 'ansible-playbook' "$STUB_LOG"; then
    ASSERT_FAIL=$((ASSERT_FAIL + 1))
    echo "FAIL: --tf-only should not run ansible-playbook" >&2
    return 1
  fi
  ASSERT_PASS=$((ASSERT_PASS + 1))
}

test_ansible_only_invokes_site() {
  fixture_with_inventory "$EXEBOX_ROOT"
  run_bootstrap --ansible-only
  assert_exit 0 "$RUN_RC" "--ansible-only exit"
  assert_contains "$(cat "$STUB_LOG")" "ansible-playbook playbooks/site.yml" "ansible-only site.yml"
  if grep -q 'terraform' "$STUB_LOG"; then
    ASSERT_FAIL=$((ASSERT_FAIL + 1))
    echo "FAIL: --ansible-only should not run terraform" >&2
    return 1
  fi
  ASSERT_PASS=$((ASSERT_PASS + 1))
}

test_pangolin_invokes_pangolin_playbook() {
  fixture_with_inventory "$EXEBOX_ROOT"
  fixture_with_pangolin_secrets "$EXEBOX_ROOT"
  run_bootstrap --pangolin
  assert_exit 0 "$RUN_RC" "--pangolin exit"
  assert_contains "$(cat "$STUB_LOG")" "ansible-playbook playbooks/pangolin.yml" "pangolin playbook"
}

test_newt_missing_secrets() {
  fixture_with_inventory "$EXEBOX_ROOT"
  run_bootstrap --newt
  assert_exit 1 "$RUN_RC" "newt missing secrets exit"
  assert_contains "$RUN_OUT" "secrets.yml" "newt secrets error"
}

test_newt_missing_api_key() {
  fixture_with_inventory "$EXEBOX_ROOT"
  fixture_with_pangolin_secrets "$EXEBOX_ROOT"
  run_bootstrap --newt
  assert_exit 1 "$RUN_RC" "newt missing api key exit"
  assert_contains "$RUN_OUT" "pangolin_api_key" "newt api key error"
}

test_newt_invokes_newt_playbook() {
  fixture_with_inventory "$EXEBOX_ROOT"
  fixture_with_newt_api_secrets "$EXEBOX_ROOT"
  run_bootstrap --newt
  assert_exit 0 "$RUN_RC" "--newt exit"
  assert_contains "$(cat "$STUB_LOG")" "ansible-playbook playbooks/newt.yml" "newt playbook"
}

test_incus_missing_secrets() {
  fixture_with_inventory "$EXEBOX_ROOT"
  run_bootstrap --incus
  assert_exit 1 "$RUN_RC" "incus missing secrets exit"
  assert_contains "$RUN_OUT" "secrets.yml" "incus secrets error"
}

test_incus_missing_api_key() {
  fixture_with_inventory "$EXEBOX_ROOT"
  fixture_with_pangolin_secrets "$EXEBOX_ROOT"
  run_bootstrap --incus
  assert_exit 1 "$RUN_RC" "incus missing api key exit"
  assert_contains "$RUN_OUT" "pangolin_api_key" "incus api key error"
}

test_incus_invokes_incus_playbook() {
  fixture_with_inventory "$EXEBOX_ROOT"
  fixture_with_newt_api_secrets "$EXEBOX_ROOT"
  run_bootstrap --incus
  assert_exit 0 "$RUN_RC" "--incus exit"
  assert_contains "$(cat "$STUB_LOG")" "ansible-playbook playbooks/incus.yml" "incus playbook"
}

test_dashboard_missing_secrets() {
  fixture_with_inventory "$EXEBOX_ROOT"
  run_bootstrap --dashboard
  assert_exit 1 "$RUN_RC" "dashboard missing secrets exit"
  assert_contains "$RUN_OUT" "secrets.yml" "dashboard secrets error"
}

test_dashboard_missing_api_key() {
  fixture_with_inventory "$EXEBOX_ROOT"
  fixture_with_pangolin_secrets "$EXEBOX_ROOT"
  run_bootstrap --dashboard
  assert_exit 1 "$RUN_RC" "dashboard missing api key exit"
  assert_contains "$RUN_OUT" "pangolin_api_key" "dashboard api key error"
}

test_dashboard_missing_incus_cert() {
  fixture_with_inventory "$EXEBOX_ROOT"
  fixture_with_newt_api_secrets "$EXEBOX_ROOT"
  run_bootstrap --dashboard
  assert_exit 1 "$RUN_RC" "dashboard missing cert exit"
  assert_contains "$RUN_OUT" "incus-client" "dashboard cert error"
}

test_dashboard_invokes_exebox_web_playbook() {
  fixture_with_inventory "$EXEBOX_ROOT"
  fixture_with_newt_api_secrets "$EXEBOX_ROOT"
  mkdir -p "$EXEBOX_ROOT/infra/ansible/inventory/group_vars/hubs/incus-client"
  printf 'CERT\n' >"$EXEBOX_ROOT/infra/ansible/inventory/group_vars/hubs/incus-client/exebox-web.crt"
  printf 'KEY\n' >"$EXEBOX_ROOT/infra/ansible/inventory/group_vars/hubs/incus-client/exebox-web.key"
  run_bootstrap --dashboard
  assert_exit 0 "$RUN_RC" "--dashboard exit"
  assert_contains "$(cat "$STUB_LOG")" "ansible-playbook playbooks/exebox_web.yml" \
    "dashboard playbook"
}

test_default_runs_tf_then_ansible() {
  fixture_with_tfvars "$EXEBOX_ROOT"
  fixture_with_inventory "$EXEBOX_ROOT"
  run_bootstrap
  assert_exit 0 "$RUN_RC" "default exit"
  local log
  log="$(cat "$STUB_LOG")"
  assert_contains "$log" "terraform apply -auto-approve" "default apply"
  assert_contains "$log" "ansible-playbook playbooks/site.yml" "default site.yml"
}

test_extra_args_forwarded_to_terraform() {
  fixture_with_tfvars "$EXEBOX_ROOT"
  run_bootstrap --tf-only -- -var 'admin_user=testuser'
  assert_exit 0 "$RUN_RC" "extra args exit"
  assert_contains "$(cat "$STUB_LOG")" "terraform apply -auto-approve -var admin_user=testuser" \
    "extra args forwarded"
}

main() {
  echo "suite: scripts/bootstrap"
  run_test() {
    local name="$1"
    echo "  · $name"
    with_fixture "$name" || true
  }
  run_test test_help_exits_0
  run_test test_missing_tfvars_plan
  run_test test_ansible_only_missing_inventory
  run_test test_pangolin_missing_secrets
  run_test test_plan_invokes_terraform_plan
  run_test test_tf_only_invokes_apply
  run_test test_ansible_only_invokes_site
  run_test test_pangolin_invokes_pangolin_playbook
  run_test test_newt_missing_secrets
  run_test test_newt_missing_api_key
  run_test test_newt_invokes_newt_playbook
  run_test test_incus_missing_secrets
  run_test test_incus_missing_api_key
  run_test test_incus_invokes_incus_playbook
  run_test test_dashboard_missing_secrets
  run_test test_dashboard_missing_api_key
  run_test test_dashboard_missing_incus_cert
  run_test test_dashboard_invokes_exebox_web_playbook
  run_test test_default_runs_tf_then_ansible
  run_test test_extra_args_forwarded_to_terraform
  assert_summary "scripts/bootstrap"
}

main "$@"
