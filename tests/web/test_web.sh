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

test_incus_pinning() {
  if ! command -v node >/dev/null 2>&1 || ! command -v openssl >/dev/null 2>&1; then
    echo "SKIP: node or openssl not on PATH" >&2
    return 0
  fi
  local out rc
  set +e
  out="$(
    cd "$REPO_ROOT" &&
      node --experimental-strip-types "$TESTS_DIR/web/test_incus_pinning.mts" 2>&1
  )"
  rc=$?
  set -e
  if [[ "$rc" -ne 0 ]]; then
    echo "$out" >&2
  fi
  assert_exit 0 "$rc" "incus pinning test exit"
  assert_contains "$out" "OK tests/web/test_incus_pinning" "incus pinning ok marker"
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

test_guest_https() {
  if ! command -v node >/dev/null 2>&1; then
    echo "SKIP: node not on PATH" >&2
    return 0
  fi
  local out rc
  set +e
  out="$(
    cd "$REPO_ROOT" &&
      node --experimental-strip-types "$TESTS_DIR/web/test_guest_https.mts" 2>&1
  )"
  rc=$?
  set -e
  assert_exit 0 "$rc" "guest https unit test exit"
  assert_contains "$out" "OK tests/web/test_guest_https" "guest https ok marker"
  if [[ "$rc" -ne 0 ]]; then
    echo "$out" >&2
  fi
}

test_host_routing() {
  if ! command -v node >/dev/null 2>&1; then
    echo "SKIP: node not on PATH" >&2
    return 0
  fi
  local out rc
  set +e
  out="$(
    cd "$REPO_ROOT" &&
      node --experimental-strip-types "$TESTS_DIR/web/test_host.mts" 2>&1
  )"
  rc=$?
  set -e
  assert_exit 0 "$rc" "host routing unit test exit"
  assert_contains "$out" "OK tests/web/test_host" "host routing ok marker"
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
  assert_file_exists "$web/src/app/(app)/machines/page.tsx" "machines page"
  assert_file_exists "$web/src/app/(app)/environments/page.tsx" "environments page"
  assert_file_exists "$web/src/app/(app)/groups/page.tsx" "groups page"
  assert_file_exists "$web/src/app/(app)/members/page.tsx" "members page"
  assert_file_exists "$web/src/app/(app)/activity/page.tsx" "activity page"
  assert_file_exists "$web/src/app/(app)/settings/mail/page.tsx" "mail settings page"
  assert_file_exists "$web/src/app/(app)/layout.tsx" "dashboard AppShell layout"
  assert_file_exists "$web/src/app/site/page.tsx" "hub /site landing preview"
  assert_file_exists "$web/src/app/site/layout.tsx" "hub /site landing layout"
  assert_file_exists "$web/src/middleware.ts" "host middleware"
  assert_file_exists "$web/src/lib/host.ts" "host classification helpers"
  assert_file_exists "$web/src/components/landing/landing-page.tsx" "landing page component"
  assert_file_exists "$web/src/components/landing/iso-sandbox-stack.tsx" "isometric hero"
  assert_file_exists "$REPO_ROOT/site/src/app/page.tsx" "Vercel site landing at /"
  assert_file_exists "$REPO_ROOT/site/package.json" "site package.json"
  assert_file_exists "$REPO_ROOT/docs/package.json" "docs package.json"
  assert_file_exists "$REPO_ROOT/docs/exebox.toml" "docs exebox.toml"
  assert_file_exists "$REPO_ROOT/docs/next.config.mjs" "docs next.config"
  assert_contains "$(cat "$REPO_ROOT/docs/next.config.mjs")" "standalone" \
    "docs next.config sets standalone"
  assert_contains "$(cat "$REPO_ROOT/docs/exebox.toml")" 'public = true' \
    "docs exebox.toml is public"
  assert_file_exists "$REPO_ROOT/.agents/WEB/SITE.md" "SITE agent doc"
  assert_contains "$(cat "$REPO_ROOT/site/src/app/page.tsx")" "LandingPage" \
    "site / uses LandingPage"
  assert_contains "$(cat "$REPO_ROOT/site/src/components/landing/landing-page.tsx")" \
    "github.com/lejio/exebox" "site primary CTA is GitHub"
  assert_contains "$(cat "$REPO_ROOT/site/README.md")" "Vercel" "site README mentions Vercel"
  assert_contains "$(cat "$web/src/components/landing/iso-sandbox-stack.tsx")" "viewBox" \
    "iso hero uses SVG viewBox"
  assert_contains "$(cat "$web/src/components/landing/iso-sandbox-stack.tsx")" "<svg" \
    "iso hero renders SVG warehouse"
  assert_contains "$(cat "$web/src/components/landing/iso-sandbox-stack.tsx")" "COLUMN_HEIGHTS" \
    "iso hero uses stacked columns"
  assert_contains "$(cat "$web/src/components/landing/landing-page.tsx")" "max-w-[min(100%,720px)]" \
    "landing hero allows large iso scene"

  assert_contains "$(cat "$web/src/components/landing/landing-page.tsx")" "execute sandbox" \
    "landing hero brand execute sandbox"
  assert_contains "$(cat "$web/src/components/landing/landing-page.tsx")" "github.com/lejio/exebox" \
    "landing primary CTA is GitHub"
  assert_contains "$(cat "$web/src/components/landing/landing-chrome.tsx")" 'label="execute sandbox"' \
    "landing chrome wordmark"
  assert_contains "$(cat "$web/src/components/landing/landing-chrome.tsx")" "stacked" \
    "landing chrome stacked wordmark"
  assert_contains "$(cat "$web/src/components/brand-mark.tsx")" ">exe<" \
    "brand mark highlights exe"
  assert_contains "$(cat "$web/src/components/brand-mark.tsx")" ">box<" \
    "brand mark highlights box"
  assert_contains "$(cat "$web/src/app/layout.tsx")" "{children}" "root layout has no AppShell wrap"
  if grep -q 'AppShell' "$web/src/app/layout.tsx"; then
    assert_eq "no AppShell" "AppShell present" "root layout must not mount AppShell"
  else
    assert_eq 1 1 "root layout must not mount AppShell"
  fi
  assert_contains "$(cat "$web/src/app/(app)/layout.tsx")" "AppShell" "dashboard layout mounts AppShell"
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
  if [[ -f "$REPO_ROOT/infra/ansible/roles/exebox_web/tasks/pangolin_landing_resource.yml" ]] \
    || grep -q "exebox_web_landing_resource_name" \
      "$REPO_ROOT/infra/ansible/roles/exebox_web/defaults/main.yml"; then
    assert_eq "no Pangolin landing" "Pangolin landing present" \
      "apex landing is Vercel site/, not Pangolin"
  else
    assert_eq 1 1 "apex landing is Vercel site/, not Pangolin"
  fi
  assert_not_contains "$(cat "$REPO_ROOT/web/src/lib/pangolin/guest-names.ts")" '"docs"' \
    "docs subdomain allowed for public docs sandbox"
  assert_file_exists "$REPO_ROOT/web/src/lib/pangolin/guest-https.ts" \
    "guest HTTPS Pangolin helper"
  assert_contains "$(cat "$REPO_ROOT/web/src/lib/pangolin/guest-https.ts")" "ensureGuestHttps" \
    "ensureGuestHttps exported"
  assert_contains "$(cat "$REPO_ROOT/web/src/lib/pangolin/guest-https.ts")" "deleteGuestHttps" \
    "deleteGuestHttps exported"
  assert_contains "$(cat "$REPO_ROOT/web/src/lib/agent/lifecycle.ts")" "ensureGuestHttps" \
    "agent create wires guest HTTPS"
  assert_contains "$(cat "$REPO_ROOT/web/src/lib/incus/purge.ts")" "deleteGuestHttps" \
    "purge removes guest HTTPS"
}

main() {
  echo "suite: web"
  run_test test_incus_map
  run_test test_incus_pinning
  run_test test_arch_labels
  run_test test_group_filter
  run_test test_mail_template
  run_test test_agent_api
  run_test test_guest_https
  run_test test_host_routing
  run_test test_brand_assets
  assert_summary "web"
}

main "$@"
