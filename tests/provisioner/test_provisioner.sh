#!/usr/bin/env bash
# Offline provisioner unit tests.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=../lib/assert.sh
source "$ROOT/tests/lib/assert.sh"

need_node() {
  if ! command -v node >/dev/null 2>&1; then
    echo "SKIP provisioner (node not on PATH)"
    exit 0
  fi
}

test_provisioner_units() {
  if [[ ! -f "$ROOT/provisioner/dist/fleet.js" ]] ||
    [[ ! -f "$ROOT/provisioner/dist/worker-settings.js" ]] ||
    [[ ! -f "$ROOT/provisioner/dist/groups.js" ]] ||
    [[ ! -f "$ROOT/provisioner/dist/mail.js" ]]; then
    (cd "$ROOT/provisioner" && npm run build) || {
      ASSERT_FAIL=$((ASSERT_FAIL + 1))
      echo "FAIL: provisioner build" >&2
      return 1
    }
  fi
  # Always rebuild so new groupId / mail / groups code is in dist
  (cd "$ROOT/provisioner" && npm run build) || {
    ASSERT_FAIL=$((ASSERT_FAIL + 1))
    echo "FAIL: provisioner build" >&2
    return 1
  }
  if node "$ROOT/tests/provisioner/test_provisioner.mjs"; then
    ASSERT_PASS=$((ASSERT_PASS + 1))
  else
    ASSERT_FAIL=$((ASSERT_FAIL + 1))
    echo "FAIL: provisioner unit tests" >&2
    return 1
  fi
}

main() {
  need_node
  echo "suite: provisioner"
  run_test test_provisioner_units
  assert_summary "provisioner"
}

main "$@"
