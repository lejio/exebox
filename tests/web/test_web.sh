#!/usr/bin/env bash
# Web offline tests (Incus DTO mapping; no live hosts).
set -euo pipefail

TESTS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_ROOT="$(cd "$TESTS_DIR/.." && pwd)"

# shellcheck source=../lib/assert.sh
source "$TESTS_DIR/lib/assert.sh"

test_incus_map() {
  if ! command -v node >/dev/null 2>&1; then
    echo "SKIP: node not on PATH" >&2
    return 0
  fi
  local out rc
  set +e
  out="$(
    cd "$REPO_ROOT" &&
      node --experimental-strip-types "$TESTS_DIR/web/test_incus_map.mts" 2>&1
  )"
  rc=$?
  set -e
  assert_exit 0 "$rc" "incus map unit test exit"
  assert_contains "$out" "OK tests/web/test_incus_map" "incus map ok marker"
  if [[ "$rc" -ne 0 ]]; then
    echo "$out" >&2
  fi
}

test_arch_labels() {
  if ! command -v node >/dev/null 2>&1; then
    echo "SKIP: node not on PATH" >&2
    return 0
  fi
  local out rc
  set +e
  out="$(
    cd "$REPO_ROOT" &&
      node --experimental-strip-types "$TESTS_DIR/web/test_arch.mts" 2>&1
  )"
  rc=$?
  set -e
  assert_exit 0 "$rc" "arch labels unit test exit"
  assert_contains "$out" "OK tests/web/test_arch" "arch labels ok marker"
  if [[ "$rc" -ne 0 ]]; then
    echo "$out" >&2
  fi
}

test_group_filter() {
  if ! command -v node >/dev/null 2>&1; then
    echo "SKIP: node not on PATH" >&2
    return 0
  fi
  local out rc
  set +e
  out="$(
    cd "$REPO_ROOT" &&
      node --experimental-strip-types "$TESTS_DIR/web/test_group_filter.mts" 2>&1
  )"
  rc=$?
  set -e
  assert_exit 0 "$rc" "group filter unit test exit"
  assert_contains "$out" "OK tests/web/test_group_filter" "group filter ok marker"
  if [[ "$rc" -ne 0 ]]; then
    echo "$out" >&2
  fi
}

test_mail_template() {
  if ! command -v node >/dev/null 2>&1; then
    echo "SKIP: node not on PATH" >&2
    return 0
  fi
  local out rc
  set +e
  out="$(
    cd "$REPO_ROOT" &&
      node --experimental-strip-types "$TESTS_DIR/web/test_mail.mts" 2>&1
  )"
  rc=$?
  set -e
  assert_exit 0 "$rc" "mail template unit test exit"
  assert_contains "$out" "OK tests/web/test_mail" "mail template ok marker"
  if [[ "$rc" -ne 0 ]]; then
    echo "$out" >&2
  fi
}

test_agent_api() {
  if ! command -v node >/dev/null 2>&1; then
    echo "SKIP: node not on PATH" >&2
    return 0
  fi
  local out rc
  set +e
  out="$(
    cd "$REPO_ROOT" &&
      node --experimental-strip-types "$TESTS_DIR/web/test_agent_api.mts" 2>&1
  )"
  rc=$?
  set -e
  assert_exit 0 "$rc" "agent api unit test exit"
  assert_contains "$out" "OK tests/web/test_agent_api" "agent api ok marker"
  if [[ "$rc" -ne 0 ]]; then
    echo "$out" >&2
  fi
}

test_brand_assets() {
  local web="$REPO_ROOT/web"
  assert_file_exists "$web/public/exebox_black.svg" "light-mode logo"
  assert_file_exists "$web/public/exebox_white.svg" "dark-mode logo"
  assert_file_exists "$web/src/app/icon.svg" "tab icon (light-mode mark)"
  assert_file_exists "$web/src/components/brand-mark.tsx" "brand mark component"
  assert_contains "$(cat "$web/src/components/brand-mark.tsx")" "exebox_black.svg" "brand uses black mark"
  assert_contains "$(cat "$web/src/components/brand-mark.tsx")" "exebox_white.svg" "brand uses white mark"
  assert_contains "$(cat "$web/src/components/brand-mark.tsx")" "ExeBox" "brand wordmark ExeBox"
  # Favicon must match the light-mode (black) mark, not the white one.
  assert_eq \
    "$(cksum <"$web/public/exebox_black.svg" | awk '{print $1" "$2}')" \
    "$(cksum <"$web/src/app/icon.svg" | awk '{print $1" "$2}')" \
    "icon.svg matches light-mode logo"
  assert_file_exists "$web/src/components/shell/sidebar.tsx" "sidebar shell"
  assert_file_exists "$web/src/components/shell/app-shell.tsx" "app shell"
  assert_contains "$(cat "$web/src/components/shell/app-shell.tsx")" "min-h-svh" \
    "app shell is at least full viewport height"
  assert_contains "$(cat "$web/src/components/shell/sidebar.tsx")" "h-svh" \
    "sidebar spans full viewport height"
  assert_contains "$(cat "$web/src/components/shell/sidebar.tsx")" "ThemeToggle" \
    "theme toggle is in the sidebar"
  assert_contains "$(cat "$web/src/components/shell/sidebar.tsx")" "Collapse sidebar" \
    "collapse control is in the sidebar header"
  assert_contains "$(cat "$web/src/components/shell/sidebar.tsx")" "justify-center gap-0 self-center" \
    "collapsed nav icons are centered in their hit target"
  # ThemeToggle should appear after nav (footer), collapse aria in header before nav
  local sidebar theme_line collapse_line
  sidebar="$(cat "$web/src/components/shell/sidebar.tsx")"
  collapse_line="$(awk '/Collapse sidebar|Expand sidebar/ { print NR; exit }' <<<"$sidebar")"
  theme_line="$(awk '/<ThemeToggle/ { print NR; exit }' <<<"$sidebar")"
  if [[ -n "$collapse_line" && -n "$theme_line" && "$collapse_line" -lt "$theme_line" ]]; then
    assert_eq 1 1 "collapse control above theme toggle"
  else
    assert_eq "collapse before theme" "collapse@$collapse_line theme@$theme_line" \
      "collapse control above theme toggle"
  fi
  assert_file_exists "$web/src/components/ui/textarea.tsx" "shadcn textarea"
  assert_contains "$(cat "$web/src/components/mail-settings-page.tsx")" "SelectTrigger" \
    "mail provider uses shadcn Select"
  assert_file_exists "$web/src/components/edit-worker-modal.tsx" "edit worker modal"
  assert_file_exists "$web/src/app/api/workers/[name]/route.ts" "worker API route"
  assert_file_exists "$web/src/app/machines/page.tsx" "machines page"
  assert_file_exists "$web/src/app/environments/page.tsx" "environments page"
  assert_file_exists "$web/src/app/groups/page.tsx" "groups page"
  assert_file_exists "$web/src/app/members/page.tsx" "members page"
  assert_file_exists "$web/src/app/activity/page.tsx" "activity page"
  assert_file_exists "$web/src/app/settings/mail/page.tsx" "mail settings page"
  assert_contains "$(cat "$web/src/components/shell/sidebar.tsx")" "/activity" \
    "sidebar links to activity"
  assert_file_exists "$web/src/app/api/metrics/history/route.ts" "metrics history API"
  assert_file_exists "$web/src/app/api/events/route.ts" "events API"
  assert_contains "$(cat "$web/src/components/edit-worker-modal.tsx")" "confirmName" \
    "edit modal requires name retype to remove"
  assert_contains "$(cat "$web/src/components/edit-worker-modal.tsx")" "Remove worker" \
    "edit modal has remove worker action"
  assert_contains "$(cat "$web/src/components/dashboard/sections.tsx")" "Pool" \
    "pool section exists"
  assert_contains "$(cat "$web/src/components/dashboard/sections.tsx")" "Machines" \
    "machines section exists"
  assert_file_exists "$web/src/components/purge-environments.tsx" "purge environments UI"
  assert_file_exists "$web/src/app/api/environments/[name]/route.ts" "purge one API"
  assert_file_exists "$web/src/app/api/environments/purge/route.ts" "purge all API"
  assert_contains "$(cat "$web/src/components/purge-environments.tsx")" "Purge all" \
    "purge all control"
  assert_contains "$(cat "$web/src/lib/incus/purge.ts")" "stopAndDeleteInstance" \
    "purge stops and deletes Incus instances"
  assert_file_exists "$web/src/app/api/v1/sandboxes/route.ts" "agent sandboxes API"
  assert_file_exists "$web/src/app/api/v1/sandboxes/[name]/route.ts" "agent sandbox by name API"
  assert_file_exists "$web/src/app/api/v1/sandboxes/[name]/exec/route.ts" "agent named exec API"
  assert_file_exists "$web/src/app/api/v1/exec/route.ts" "agent ephemeral exec API"
  assert_file_exists "$web/src/app/api/v1/openapi.json/route.ts" "agent OpenAPI route"
  assert_file_exists "$web/src/lib/agent/auth.ts" "agent API auth"
  assert_contains "$(cat "$web/src/lib/agent/auth.ts")" "requireAgentApiKey" \
    "agent Bearer auth helper"
  assert_file_exists "$REPO_ROOT/infra/ansible/roles/exebox_web/tasks/pangolin_agent_resource.yml" \
    "Pangolin agent resource tasks"
  assert_contains "$(cat "$REPO_ROOT/infra/ansible/roles/exebox_web/defaults/main.yml")" \
    "exebox_web_agent_subdomain" "agent subdomain default"
}

main() {
  echo "suite: web"
  run_test test_incus_map
  run_test test_arch_labels
  run_test test_group_filter
  run_test test_mail_template
  run_test test_agent_api
  run_test test_brand_assets
  assert_summary "web"
}

main "$@"
