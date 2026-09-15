#!/usr/bin/env bash
# Offline tests for local/ Docker simulation (no docker required).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=../lib/assert.sh
source "$ROOT/tests/lib/assert.sh"

LOCAL="$ROOT/local"

test_layout() {
  assert_file_exists "$LOCAL/docker-compose.yml"
  assert_file_exists "$LOCAL/up.sh"
  assert_file_exists "$LOCAL/down.sh"
  assert_file_exists "$LOCAL/gen-certs.sh"
  assert_file_exists "$LOCAL/workers.json"
  assert_file_exists "$LOCAL/workers.host.json"
  assert_file_exists "$LOCAL/mock-incus/server.mjs"
  assert_file_exists "$LOCAL/mock-incus/Dockerfile"
  assert_file_exists "$LOCAL/web.Dockerfile"
  assert_file_exists "$LOCAL/pangolin/config/config.yml.example"
  assert_file_exists "$LOCAL/pangolin/config/traefik/traefik_config.yml"
  assert_file_exists "$LOCAL/pangolin/config/traefik/dynamic_config.yml"
  assert_file_exists "$ROOT/.agents/LOCAL/OVERVIEW.md"
}

test_compose_services() {
  local compose
  compose="$(cat "$LOCAL/docker-compose.yml")"
  assert_contains "$compose" "mock-incus-contabo" "compose has contabo mock"
  assert_contains "$compose" "mock-incus-oci-a" "compose has oci-a mock"
  assert_contains "$compose" "mock-incus-oci-b" "compose has oci-b mock"
  assert_contains "$compose" "exebox-web" "compose has exebox-web"
  assert_contains "$compose" 'profiles: ["hub"]' "hub profile on pangolin"
  assert_contains "$compose" "fosrl/pangolin:1.21.0" "real pangolin image pinned"
  assert_contains "$compose" "fosrl/gerbil:1.4.3" "real gerbil image pinned"
  assert_not_contains "$compose" "fosrl/pangolin:latest" "local hub must not float pangolin:latest"
  assert_not_contains "$compose" "fosrl/gerbil:latest" "local hub must not float gerbil:latest"
  assert_contains "$compose" '"3000:3080"' "dashboard published on :3000"
  assert_not_contains "$compose" "letsencrypt" "local compose must not use letsencrypt"
}

test_workers_json() {
  local docker_workers host_workers
  docker_workers="$(cat "$LOCAL/workers.json")"
  host_workers="$(cat "$LOCAL/workers.host.json")"
  assert_contains "$docker_workers" "mock-incus-contabo:8443" "docker workers use service DNS"
  assert_contains "$docker_workers" "exebox-oci-a" "docker workers list oci-a"
  assert_contains "$host_workers" "127.0.0.1:18443" "host workers use published ports"
  assert_contains "$host_workers" "127.0.0.1:18445" "host workers include oci-b port"
}

test_pangolin_local_tls() {
  local traefik dynamic example
  traefik="$(cat "$LOCAL/pangolin/config/traefik/traefik_config.yml")"
  dynamic="$(cat "$LOCAL/pangolin/config/traefik/dynamic_config.yml")"
  example="$(cat "$LOCAL/pangolin/config/config.yml.example")"
  assert_contains "$traefik" "/certs/exebox.local.crt" "file TLS cert"
  assert_not_contains "$traefik" "acme" "no ACME in local traefik"
  assert_contains "$dynamic" "app.exebox.local" "app host route"
  assert_contains "$dynamic" "http://exebox-web:3080" "app targets exebox-web"
  assert_contains "$example" "REPLACE_ME_LOCAL_SECRET" "example keeps placeholder secret"
  assert_contains "$example" "exebox.local" "local base domain"
}

test_mock_incus_routes() {
  local server
  server="$(cat "$LOCAL/mock-incus/server.mjs")"
  assert_contains "$server" "/1.0/resources" "mock resources"
  assert_contains "$server" "/1.0/storage-pools" "mock pools"
  assert_contains "$server" "/1.0/instances" "mock instances"
  assert_contains "$server" 'method === "DELETE"' "mock instance delete"
  assert_contains "$server" "LIVE_NAMES" "mock mutable instance set"
  assert_contains "$server" "requestCert: true" "mTLS requestCert"
  assert_contains "$server" "rejectUnauthorized: true" "mTLS rejectUnauthorized"
}

test_gen_certs() {
  if ! command -v openssl >/dev/null 2>&1; then
    echo "SKIP test_gen_certs (no openssl)"
    return 0
  fi
  bash "$LOCAL/gen-certs.sh" --force >/dev/null
  assert_file_exists "$LOCAL/certs/ca.crt"
  assert_file_exists "$LOCAL/certs/exebox-web.crt"
  assert_file_exists "$LOCAL/certs/exebox-web.key"
  assert_file_exists "$LOCAL/certs/mock-incus-contabo.crt"
  assert_file_exists "$LOCAL/certs/mock-incus-oci-a.key"
  assert_file_exists "$LOCAL/certs/exebox.local.crt"

  local out
  out="$(bash "$LOCAL/gen-certs.sh" 2>&1)"
  assert_contains "$out" "already present" "gen-certs idempotent without --force"
}

test_mock_incus_http_shape() {
  if ! command -v node >/dev/null 2>&1; then
    echo "SKIP test_mock_incus_http_shape (no node)"
    return 0
  fi
  if ! command -v openssl >/dev/null 2>&1; then
    echo "SKIP test_mock_incus_http_shape (no openssl)"
    return 0
  fi
  local out rc
  set +e
  out="$(node "$ROOT/tests/local/test_mock_incus_shape.mjs" 2>&1)"
  rc=$?
  set -e
  assert_exit 0 "$rc" "mock-incus shape exit"
  assert_contains "$out" "mock-incus shape OK" "mock-incus shape ok marker"
  if [[ "$rc" -ne 0 ]]; then
    echo "$out" >&2
  fi
}

run_test test_layout
run_test test_compose_services
run_test test_workers_json
run_test test_pangolin_local_tls
run_test test_mock_incus_routes
run_test test_gen_certs
run_test test_mock_incus_http_shape

assert_summary "local"
