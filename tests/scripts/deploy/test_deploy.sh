#!/usr/bin/env bash
# Unit tests for infra/scripts/deploy.sh (PATH stubs; no real TF/Ansible).
set -euo pipefail

TESTS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
REPO_ROOT="$(cd "$TESTS_DIR/.." && pwd)"
DEPLOY="$REPO_ROOT/infra/scripts/deploy.sh"

# shellcheck source=../../lib/assert.sh
source "$TESTS_DIR/lib/assert.sh"
# shellcheck source=../../lib/fixture_root.sh
source "$TESTS_DIR/lib/fixture_root.sh"

EXEBOX_ROOT=""
STUB_BIN=""
STUB_LOG=""
RUN_RC=0
RUN_OUT=""

run_deploy() {
  local out
  set +e
  out="$(EXEBOX_ROOT="$EXEBOX_ROOT" PATH="$STUB_BIN:$PATH" "$DEPLOY" "$@" 2>&1)"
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

fixture_ready_for_full_deploy() {
  local root="$1"
  fixture_with_tfvars "$root"
  fixture_with_inventory "$root"
  fixture_with_newt_api_secrets "$root"
  mkdir -p "$root/infra/ansible/inventory/group_vars/hubs/incus-client"
  printf 'CERT\n' >"$root/infra/ansible/inventory/group_vars/hubs/incus-client/exebox-web.crt"
  printf 'KEY\n' >"$root/infra/ansible/inventory/group_vars/hubs/incus-client/exebox-web.key"
}

test_help_exits_0() {
  run_deploy --help
  assert_exit 0 "$RUN_RC" "--help exit"
  assert_contains "$RUN_OUT" "Usage: deploy.sh" "--help usage"
}

test_bad_from_exits_1() {
  run_deploy --from nope
  assert_exit 1 "$RUN_RC" "bad --from exit"
  assert_contains "$RUN_OUT" "unknown --from" "bad --from message"
}

test_yes_fails_without_api_secrets() {
  fixture_with_tfvars "$EXEBOX_ROOT"
  fixture_with_inventory "$EXEBOX_ROOT"
  fixture_with_pangolin_secrets "$EXEBOX_ROOT"
  run_deploy --yes
  assert_exit 1 "$RUN_RC" "missing api secrets exit"
  assert_contains "$RUN_OUT" "pangolin_api_key" "missing api key message"
  local log
  log="$(cat "$STUB_LOG")"
  assert_contains "$log" "ansible-playbook playbooks/pangolin.yml" "ran pangolin before fail"
  if grep -q 'newt.yml' "$STUB_LOG"; then
    ASSERT_FAIL=$((ASSERT_FAIL + 1))
    echo "FAIL: should not run newt without API secrets" >&2
    return 1
  fi
  ASSERT_PASS=$((ASSERT_PASS + 1))
}

test_full_deploy_invokes_all_stages() {
  fixture_ready_for_full_deploy "$EXEBOX_ROOT"
  run_deploy --yes
  assert_exit 0 "$RUN_RC" "full deploy exit"
  local log
  log="$(cat "$STUB_LOG")"
  assert_contains "$log" "terraform apply -auto-approve" "phase1 apply"
  assert_contains "$log" "ansible-playbook playbooks/site.yml" "phase1 site"
  assert_contains "$log" "ansible-playbook playbooks/pangolin.yml" "pangolin"
  assert_contains "$log" "ansible-playbook playbooks/newt.yml" "newt"
  assert_contains "$log" "ansible-playbook playbooks/incus.yml" "incus"
  assert_contains "$log" "ansible-playbook playbooks/exebox_web.yml" "dashboard"
  # Order: site before pangolin before newt before incus before dashboard
  local site_n pangolin_n newt_n incus_n dash_n
  site_n="$(grep -n 'site.yml' "$STUB_LOG" | head -1 | cut -d: -f1)"
  pangolin_n="$(grep -n 'pangolin.yml' "$STUB_LOG" | head -1 | cut -d: -f1)"
  newt_n="$(grep -n 'newt.yml' "$STUB_LOG" | head -1 | cut -d: -f1)"
  incus_n="$(grep -n 'incus.yml' "$STUB_LOG" | head -1 | cut -d: -f1)"
  dash_n="$(grep -n 'exebox_web.yml' "$STUB_LOG" | head -1 | cut -d: -f1)"
  if [[ "$site_n" -lt "$pangolin_n" && "$pangolin_n" -lt "$newt_n" && "$newt_n" -lt "$incus_n" && "$incus_n" -lt "$dash_n" ]]; then
    ASSERT_PASS=$((ASSERT_PASS + 1))
    echo "PASS: stage order"
  else
    ASSERT_FAIL=$((ASSERT_FAIL + 1))
    echo "FAIL: stage order ($site_n $pangolin_n $newt_n $incus_n $dash_n)" >&2
    return 1
  fi
}

test_from_newt_skips_earlier_stages() {
  fixture_ready_for_full_deploy "$EXEBOX_ROOT"
  run_deploy --yes --from newt
  assert_exit 0 "$RUN_RC" "--from newt exit"
  local log
  log="$(cat "$STUB_LOG")"
  if grep -qE 'terraform |site\.yml|pangolin\.yml' "$STUB_LOG"; then
    ASSERT_FAIL=$((ASSERT_FAIL + 1))
    echo "FAIL: --from newt should skip phase 1 and pangolin" >&2
    echo "  log: $log" >&2
    return 1
  fi
  ASSERT_PASS=$((ASSERT_PASS + 1))
  assert_contains "$log" "ansible-playbook playbooks/newt.yml" "from-newt runs newt"
  assert_contains "$log" "ansible-playbook playbooks/incus.yml" "from-newt runs incus"
  assert_contains "$log" "ansible-playbook playbooks/exebox_web.yml" "from-newt runs dashboard"
}

test_extra_args_forwarded_on_site_stage() {
  fixture_ready_for_full_deploy "$EXEBOX_ROOT"
  run_deploy --yes -- -var 'admin_user=testuser'
  assert_exit 0 "$RUN_RC" "extra args exit"
  assert_contains "$(cat "$STUB_LOG")" "terraform apply -auto-approve -var admin_user=testuser" \
    "extra args forwarded to terraform"
}

main() {
  echo "suite: scripts/deploy"
  run_test() {
    local name="$1"
    echo "  · $name"
    with_fixture "$name" || true
  }
  run_test test_help_exits_0
  run_test test_bad_from_exits_1
  run_test test_yes_fails_without_api_secrets
  run_test test_full_deploy_invokes_all_stages
  run_test test_from_newt_skips_earlier_stages
  run_test test_extra_args_forwarded_on_site_stage
  assert_summary "scripts/deploy"
}

main "$@"
