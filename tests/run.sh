#!/usr/bin/env bash
# Exebox offline test runner.
# Usage: ./tests/run.sh [scripts|ansible|terraform|web|provisioner|cli|local|ci|all]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SUITE="${1:-all}"

FAILED=0

run_suite() {
  local name="$1"
  local script="$2"
  echo "==> $name"
  if bash "$script"; then
    echo "OK $name"
  else
    echo "FAIL $name" >&2
    FAILED=1
  fi
  echo ""
}

case "$SUITE" in
  scripts | bootstrap)
    run_suite "scripts/bootstrap" "$ROOT/tests/scripts/bootstrap/test_bootstrap.sh"
    run_suite "scripts/deploy" "$ROOT/tests/scripts/deploy/test_deploy.sh"
    ;;
  ansible)
    run_suite "ansible" "$ROOT/tests/ansible/test_syntax.sh"
    ;;
  terraform)
    run_suite "terraform" "$ROOT/tests/terraform/test_validate.sh"
    ;;
  web)
    run_suite "web" "$ROOT/tests/web/test_web.sh"
    ;;
  provisioner)
    run_suite "provisioner" "$ROOT/tests/provisioner/test_provisioner.sh"
    ;;
  cli)
    run_suite "cli" "$ROOT/tests/cli/test_cli.sh"
    ;;
  local)
    run_suite "local" "$ROOT/tests/local/test_local.sh"
    ;;
  ci)
    run_suite "ci" "$ROOT/tests/ci/test_ci.sh"
    ;;
  all)
    run_suite "scripts/bootstrap" "$ROOT/tests/scripts/bootstrap/test_bootstrap.sh"
    run_suite "scripts/deploy" "$ROOT/tests/scripts/deploy/test_deploy.sh"
    run_suite "ansible" "$ROOT/tests/ansible/test_syntax.sh"
    run_suite "terraform" "$ROOT/tests/terraform/test_validate.sh"
    run_suite "web" "$ROOT/tests/web/test_web.sh"
    run_suite "provisioner" "$ROOT/tests/provisioner/test_provisioner.sh"
    run_suite "cli" "$ROOT/tests/cli/test_cli.sh"
    run_suite "local" "$ROOT/tests/local/test_local.sh"
    run_suite "ci" "$ROOT/tests/ci/test_ci.sh"
    ;;
  -h | --help)
    cat <<'EOF'
Usage: ./tests/run.sh [scripts|ansible|terraform|web|provisioner|cli|local|ci|all]

  scripts       bootstrap.sh + deploy.sh unit tests (PATH stubs)
  ansible       playbook syntax-check
  terraform     fmt -check + validate (fixture tfvars)
  web           Incus DTO mapping unit tests (node)
  provisioner   fleet / workers-merge / provider registry (node)
  cli           Rust exebox CLI unit tests (cargo)
  local         local Docker simulation layout + mock Incus shape
  ci            GitHub Actions runner service against mock Incus (node)
  all           run every suite (default)
EOF
    exit 0
    ;;
  *)
    echo "error: unknown suite '$SUITE' (use scripts|ansible|terraform|web|provisioner|cli|local|ci|all)" >&2
    exit 1
    ;;
esac

if [[ "$FAILED" -ne 0 ]]; then
  echo "tests failed" >&2
  exit 1
fi
echo "all requested suites passed"
