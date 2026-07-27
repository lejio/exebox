#!/usr/bin/env bash
# Tiny assert helpers for Exebox offline tests. Source from test scripts.
# shellcheck disable=SC2034

ASSERT_PASS=0
ASSERT_FAIL=0

assert_eq() {
  local expected="$1" actual="$2" msg="${3:-}"
  if [[ "$expected" == "$actual" ]]; then
    ASSERT_PASS=$((ASSERT_PASS + 1))
    return 0
  fi
  ASSERT_FAIL=$((ASSERT_FAIL + 1))
  echo "FAIL: ${msg:-assert_eq}" >&2
  echo "  expected: $expected" >&2
  echo "  actual:   $actual" >&2
  return 1
}

assert_contains() {
  local haystack="$1" needle="$2" msg="${3:-}"
  if [[ "$haystack" == *"$needle"* ]]; then
    ASSERT_PASS=$((ASSERT_PASS + 1))
    return 0
  fi
  ASSERT_FAIL=$((ASSERT_FAIL + 1))
  echo "FAIL: ${msg:-assert_contains}" >&2
  echo "  needle:   $needle" >&2
  echo "  haystack: $haystack" >&2
  return 1
}

assert_not_contains() {
  local haystack="$1" needle="$2" msg="${3:-}"
  if [[ "$haystack" != *"$needle"* ]]; then
    ASSERT_PASS=$((ASSERT_PASS + 1))
    return 0
  fi
  ASSERT_FAIL=$((ASSERT_FAIL + 1))
  echo "FAIL: ${msg:-assert_not_contains}" >&2
  echo "  unexpected needle: $needle" >&2
  echo "  haystack: $haystack" >&2
  return 1
}

assert_exit() {
  local expected="$1" actual="$2" msg="${3:-}"
  assert_eq "$expected" "$actual" "${msg:-exit code}"
}

assert_file_exists() {
  local path="$1" msg="${2:-file exists: $1}"
  if [[ -e "$path" ]]; then
    ASSERT_PASS=$((ASSERT_PASS + 1))
    return 0
  fi
  ASSERT_FAIL=$((ASSERT_FAIL + 1))
  echo "FAIL: $msg" >&2
  return 1
}

assert_file_missing() {
  local path="$1" msg="${2:-file missing: $1}"
  if [[ ! -e "$path" ]]; then
    ASSERT_PASS=$((ASSERT_PASS + 1))
    return 0
  fi
  ASSERT_FAIL=$((ASSERT_FAIL + 1))
  echo "FAIL: $msg (still exists)" >&2
  return 1
}

# Run a named test function. Continues after failures.
run_test() {
  local name="$1"
  echo "  · $name"
  if ! "$name"; then
    : # failure already counted inside asserts; keep going
  fi
}

# Print summary; exit non-zero if any assert failed.
assert_summary() {
  local suite="${1:-tests}"
  echo ""
  echo "$suite: $ASSERT_PASS passed, $ASSERT_FAIL failed"
  if [[ "$ASSERT_FAIL" -gt 0 ]]; then
    return 1
  fi
  return 0
}
