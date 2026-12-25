#!/usr/bin/env bash
# Ansible playbook syntax-check + Pangolin/Incus template smoke checks (no remote hosts).
set -euo pipefail

TESTS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_ROOT="$(cd "$TESTS_DIR/.." && pwd)"
ANSIBLE_DIR="$REPO_ROOT/infra/ansible"
INVENTORY="$TESTS_DIR/fixtures/inventory/hosts.yml"
PANGOLIN_ROLE="$ANSIBLE_DIR/roles/pangolin"

# shellcheck source=../lib/assert.sh
source "$TESTS_DIR/lib/assert.sh"

need_ansible() {
  if ! command -v ansible-playbook >/dev/null 2>&1; then
    echo "SKIP: ansible-playbook not on PATH" >&2
    exit 0
  fi
}

syntax_check() {
  local playbook="$1"
  local label="$2"
  local out rc
  set +e
  out="$(
    cd "$ANSIBLE_DIR" &&
      ansible-playbook --syntax-check "playbooks/$playbook" -i "$INVENTORY" 2>&1
  )"
  rc=$?
  set -e
  assert_exit 0 "$rc" "$label syntax-check exit"
  if [[ "$rc" -ne 0 ]]; then
    echo "$out" >&2
  fi
}

test_site_syntax() {
  syntax_check "site.yml" "site.yml"
}

test_pangolin_syntax() {
  syntax_check "pangolin.yml" "pangolin.yml"
}

test_newt_syntax() {
  syntax_check "newt.yml" "newt.yml"
}

test_incus_syntax() {
  syntax_check "incus.yml" "incus.yml"
}

test_exebox_web_syntax() {
  syntax_check "exebox_web.yml" "exebox_web.yml"
}

test_pangolin_integration_api_templates() {
  local config dynamic
  config="$PANGOLIN_ROLE/templates/config.yml.j2"
  dynamic="$PANGOLIN_ROLE/templates/dynamic_config.yml.j2"
  assert_contains "$(cat "$config")" "enable_integration_api: true" "config enables Integration API"
  assert_contains "$(cat "$dynamic")" "pangolin_api_domain" "dynamic config routes api domain"
  assert_contains "$(cat "$dynamic")" "pangolin:3003" "dynamic config points at Integration API port"
}

test_incus_preseed_template() {
  local preseed defaults
  preseed="$ANSIBLE_DIR/roles/incus/templates/preseed.yaml.j2"
  defaults="$ANSIBLE_DIR/roles/incus/defaults/main.yml"
  assert_contains "$(cat "$preseed")" 'core.https_address: "{{ incus_https_address }}"' "preseed sets https address"
  assert_contains "$(cat "$preseed")" 'driver: "{{ incus_storage_driver }}"' "preseed sets storage driver"
  assert_contains "$(cat "$preseed")" 'ipv4.nat: "true"' "preseed enables bridge NAT"
  assert_contains "$(cat "$defaults")" 'incus_https_address: "127.0.0.1:8443"' \
    "defaults bind Incus API to localhost:8443"
  assert_contains "$(cat "$defaults")" "incus_storage_driver: dir" \
    "defaults use dir storage pool"
  assert_file_exists "$ANSIBLE_DIR/roles/incus/tasks/network.yml" \
    "network.yml ensures UFW guest egress"
  assert_contains "$(cat "$ANSIBLE_DIR/roles/incus/tasks/network.yml")" "ufw route allow" \
    "network.yml opens UFW bridge forward"
  assert_contains "$(cat "$ANSIBLE_DIR/roles/incus/tasks/main.yml")" "network.yml" \
    "role includes network tasks"
}

test_incus_cli_prep() {
  local defaults main_tasks meta profile
  defaults="$ANSIBLE_DIR/roles/incus/defaults/main.yml"
  main_tasks="$ANSIBLE_DIR/roles/incus/tasks/main.yml"
  meta="$ANSIBLE_DIR/roles/incus/tasks/metadata.yml"
  profile="$ANSIBLE_DIR/roles/incus/tasks/profile.yml"
  assert_contains "$(cat "$defaults")" "incus_profile_name: exebox" "CLI profile name"
  assert_contains "$(cat "$defaults")" "incus_images_remote_name: images" "images remote name"
  assert_contains "$(cat "$defaults")" "incus_limits_memory: 1GiB" "default sandbox RAM is 1GiB"
  assert_contains "$(cat "$main_tasks")" "images.yml" "role includes images tasks"
  assert_contains "$(cat "$main_tasks")" "profile.yml" "role includes profile tasks"
  assert_contains "$(cat "$meta")" "ssh_jump" "metadata writes ssh_jump"
  assert_file_exists "$ANSIBLE_DIR/roles/incus/tasks/images.yml" "images.yml exists"
  assert_file_exists "$profile" "profile.yml exists"
  assert_contains "$(cat "$profile")" "limits.memory=" "profile sets limits.memory"
  assert_not_contains "$(cat "$profile")" "limits.cpu" "profile does not hard-cap CPU"
}

test_incus_pool_agent() {
  local defaults main_tasks pool_tasks agent service timer env
  defaults="$ANSIBLE_DIR/roles/incus/defaults/main.yml"
  main_tasks="$ANSIBLE_DIR/roles/incus/tasks/main.yml"
  pool_tasks="$ANSIBLE_DIR/roles/incus/tasks/pool.yml"
  agent="$ANSIBLE_DIR/roles/incus/files/pool-agent.py"
  service="$ANSIBLE_DIR/roles/incus/templates/exebox-pool.service.j2"
  timer="$ANSIBLE_DIR/roles/incus/templates/exebox-pool.timer.j2"
  env="$ANSIBLE_DIR/roles/incus/templates/pool.env.j2"
  assert_contains "$(cat "$defaults")" "incus_pool_enabled: true" "pool enabled by default"
  assert_contains "$(cat "$defaults")" 'incus_pool_fraction: "0.25"' "pool fraction 25%"
  assert_contains "$(cat "$defaults")" "incus_operator_pubkey" "defaults include operator pubkey"
  assert_contains "$(cat "$main_tasks")" "pool.yml" "role includes pool tasks"
  assert_file_exists "$pool_tasks" "pool.yml exists"
  assert_file_exists "$agent" "pool-agent.py exists"
  assert_file_exists "$service" "exebox-pool.service template exists"
  assert_file_exists "$timer" "exebox-pool.timer template exists"
  assert_file_exists "$env" "pool.env template exists"
  assert_contains "$(cat "$pool_tasks")" "operator_pubkey" "pool.yml writes operator_pubkey"
  assert_contains "$(cat "$agent")" "def max_capacity" "agent defines max_capacity"
  assert_contains "$(cat "$agent")" "def warm_batch" "agent defines warm_batch"
  assert_contains "$(cat "$agent")" "def read_operator_pubkey" "agent reads operator pubkey"
  assert_contains "$(cat "$agent")" "def mark_warm_ready" "agent marks warm ready with ssh_ready"
  assert_contains "$(cat "$agent")" 'user.exebox.ssh_ready=1' "agent sets ssh_ready marker"
  assert_contains "$(cat "$agent")" 'user.exebox.pool=warm' "agent marks warm ready"
  assert_contains "$(cat "$agent")" "def reclaim_stale_warming" "agent reclaims stale warming"
  assert_contains "$(cat "$agent")" "cleaning up failed warm" "agent deletes failed warm creates"
  assert_contains "$(cat "$agent")" 'incus", "start"' "agent restarts stopped warm VMs"
  if python3 "$agent" --self-test >/dev/null; then
    ASSERT_PASS=$((ASSERT_PASS + 1))
  else
    ASSERT_FAIL=$((ASSERT_FAIL + 1))
    echo "FAIL: pool-agent --self-test" >&2
    return 1
  fi
}

test_pangolin_raw_tcp_ports_template() {
  local compose defaults traefik
  compose="$PANGOLIN_ROLE/templates/docker-compose.yml.j2"
  defaults="$PANGOLIN_ROLE/defaults/main.yml"
  traefik="$PANGOLIN_ROLE/templates/traefik_config.yml.j2"
  assert_contains "$(cat "$compose")" "pangolin_raw_tcp_ports" "compose publishes raw TCP ports"
  assert_contains "$(cat "$compose")" "condition: service_started" \
    "traefik depends_on gerbil (shared netns)"
  assert_contains "$(cat "$defaults")" "9443" "defaults include Incus proxy port 9443"
  assert_contains "$(cat "$defaults")" "9445" "defaults include Incus proxy port 9445"
  assert_contains "$(cat "$defaults")" "9452" "defaults pre-expand to Incus proxy port 9452"
  assert_not_contains "$(cat "$defaults")" "- 8443" \
    "hub raw TCP ports must not publish 8443 (Gerbil SNI)"
  assert_not_contains "$(cat "$defaults")" "- 8445" \
    "hub raw TCP ports must not publish 8445 (legacy map)"
  assert_not_contains "$(cat "$defaults")" "fosrl/pangolin:latest" \
    "pangolin image must be pinned (not :latest)"
  assert_not_contains "$(cat "$defaults")" "fosrl/gerbil:latest" \
    "gerbil image must be pinned (not :latest)"
  assert_contains "$(cat "$defaults")" "fosrl/pangolin:1.21.0" "pangolin pin 1.21.0"
  assert_contains "$(cat "$defaults")" "fosrl/gerbil:1.4.3" "gerbil pin 1.4.3"
  assert_contains "$(cat "$PANGOLIN_ROLE/templates/config.yml.j2")" "ansible_host" \
    "gerbil base_endpoint defaults to hub public IP (not CF-proxied DNS)"
  assert_contains "$(cat "$traefik")" "tcp-{{ port }}" \
    "traefik defines tcp-<port> entrypoints for raw TCP"
  assert_file_exists "$REPO_ROOT/infra/scripts/restart-pangolin-stack.sh" \
    "restart-pangolin-stack.sh exists"
  assert_contains "$(cat "$PANGOLIN_ROLE/tasks/main.yml")" "restart-pangolin-stack" \
    "pangolin role installs restart helper"
}

test_newt_version_pin() {
  local defaults
  defaults="$ANSIBLE_DIR/roles/newt/defaults/main.yml"
  assert_contains "$(cat "$defaults")" 'newt_version: "1.16.0"' "newt pinned to 1.16.0"
}

test_exebox_incus_remote_probe() {
  local defaults tasks
  defaults="$ANSIBLE_DIR/roles/exebox_web/defaults/main.yml"
  tasks="$ANSIBLE_DIR/roles/exebox_web/tasks/incus_remotes.yml"
  assert_file_exists "$REPO_ROOT/infra/scripts/check-incus-remotes.sh"
  assert_file_exists "$tasks"
  assert_contains "$(cat "$defaults")" "exebox_web_incus_check_bin" \
    "dashboard defaults include Incus remote probe"
  assert_contains "$(cat "$ANSIBLE_DIR/roles/exebox_web/tasks/main.yml")" "incus_remotes.yml" \
    "dashboard installs Incus remote probe"
  assert_file_exists "$ANSIBLE_DIR/roles/exebox_web/templates/check-incus-remotes.timer.j2"
}

test_pangolin_wildcard_acme_templates() {
  local defaults traefik compose cfg dynamic tasks secrets
  defaults="$PANGOLIN_ROLE/defaults/main.yml"
  traefik="$PANGOLIN_ROLE/templates/traefik_config.yml.j2"
  compose="$PANGOLIN_ROLE/templates/docker-compose.yml.j2"
  cfg="$PANGOLIN_ROLE/templates/config.yml.j2"
  dynamic="$PANGOLIN_ROLE/templates/dynamic_config.yml.j2"
  tasks="$PANGOLIN_ROLE/tasks/main.yml"
  secrets="$ANSIBLE_DIR/inventory/group_vars/hubs/secrets.yml.example"
  assert_contains "$(cat "$defaults")" "pangolin_acme_challenge: http" \
    "ACME defaults to HTTP-01"
  assert_contains "$(cat "$defaults")" "pangolin_acme_dns_provider: cloudflare" \
    "DNS provider default is cloudflare"
  assert_contains "$(cat "$traefik")" "dnsChallenge" "traefik template supports DNS-01"
  assert_contains "$(cat "$traefik")" "pangolin_acme_challenge" \
    "traefik gates dnsChallenge on pangolin_acme_challenge"
  assert_contains "$(cat "$traefik")" '"*.{{ pangolin_base_domain }}"' \
    "traefik requests wildcard SAN when DNS-01"
  assert_contains "$(cat "$cfg")" "prefer_wildcard_cert: true" \
    "pangolin config prefers wildcard certs when DNS-01"
  assert_contains "$(cat "$compose")" "pangolin_acme_dns_env" \
    "compose injects DNS provider env into Traefik"
  assert_contains "$(cat "$dynamic")" "use_wildcard" \
    "dynamic config can attach wildcard tls.domains"
  assert_contains "$(cat "$tasks")" "Require DNS-01 credentials" \
    "role asserts DNS env when challenge is dns"
  assert_contains "$(cat "$secrets")" "pangolin_acme_challenge: dns" \
    "secrets example documents DNS-01 wildcard setup"
  assert_contains "$(cat "$secrets")" "CLOUDFLARE_DNS_API_TOKEN" \
    "secrets example shows CLOUDFLARE_DNS_API_TOKEN"
}

test_exebox_web_defaults() {
  local defaults tasks compose
  defaults="$ANSIBLE_DIR/roles/exebox_web/defaults/main.yml"
  tasks="$ANSIBLE_DIR/roles/exebox_web/tasks/pangolin_resource.yml"
  compose="$ANSIBLE_DIR/roles/exebox_web/templates/docker-compose.yml.j2"
  assert_contains "$(cat "$defaults")" "exebox_web_port: 3080" "dashboard listens on 3080"
  assert_contains "$(cat "$defaults")" "exebox_web_subdomain: app" "dashboard subdomain is app"
  assert_contains "$(cat "$defaults")" "exebox_web_container_name: exebox-web" \
    "dashboard runs as Docker container exebox-web"
  assert_contains "$(cat "$defaults")" "exebox_web_docker_network: pangolin" \
    "dashboard joins pangolin Docker network"
  assert_contains "$(cat "$defaults")" "exebox_web_fleet_hosts_json" \
    "dashboard merges fleet registry into workers JSON"
  assert_contains "$(cat "$defaults")" "exebox_web_worker_settings_json" \
    "dashboard knows worker settings path"
  assert_contains "$(cat "$defaults")" "exebox_web_compute_groups_json" \
    "dashboard knows compute groups path"
  assert_contains "$(cat "$defaults")" "exebox_web_mail_json" \
    "dashboard knows mail config path"
  assert_contains "$(cat "$defaults")" "exebox_web_provisioner_sock" \
    "dashboard knows provisioner socket path"
  assert_contains "$(cat "$defaults")" "exebox_web_agent_subdomain: agent" \
    "agent API subdomain"
  assert_contains "$(cat "$defaults")" "exebox_web_agent_api_keys_file" \
    "agent API keys file path"
  assert_file_exists "$ANSIBLE_DIR/roles/exebox_web/tasks/pangolin_agent_resource.yml" \
    "pangolin agent resource tasks"
  assert_contains "$(cat "$ANSIBLE_DIR/roles/exebox_web/tasks/pangolin_agent_resource.yml")" \
    "sso: false" "agent resource disables SSO"
  if grep -q "pangolin_landing_resource" "$ANSIBLE_DIR/roles/exebox_web/tasks/main.yml" \
    || [[ -f "$ANSIBLE_DIR/roles/exebox_web/tasks/pangolin_landing_resource.yml" ]]; then
    assert_eq "no landing resource" "landing resource present" \
      "apex marketing is Vercel (site/), not Pangolin"
  else
    assert_eq 1 1 "apex marketing is Vercel (site/), not Pangolin"
  fi
  if grep -q "exebox_web_landing_resource_name" "$defaults"; then
    assert_eq "no landing default" "landing default present" \
      "exebox_web defaults omit landing resource"
  else
    assert_eq 1 1 "exebox_web defaults omit landing resource"
  fi
  assert_contains "$(cat "$compose")" "external: true" "compose uses external pangolin network"
  assert_contains "$(cat "$compose")" "exebox_web_provisioner_sock" \
    "compose mounts provisioner Unix socket"
  assert_contains "$(cat "$compose")" "exebox_web_agent_api_keys_file" \
    "compose mounts agent API keys"
  assert_contains "$(cat "$compose")" "exebox_web_worker_settings_json" \
    "compose mounts worker settings JSON"
  assert_contains "$(cat "$compose")" "exebox_web_fleet_hosts_json" \
    "compose mounts fleet hosts JSON"
  assert_contains "$(cat "$tasks")" 'type: local' "dashboard creates local Pangolin site"
  assert_contains "$(cat "$tasks")" "roles/add" \
    "dashboard grants role-based SSO access for invitees"
  local web_env="$ANSIBLE_DIR/roles/exebox_web/templates/web.env.j2"
  assert_contains "$(cat "$web_env")" "PANGOLIN_API_KEY" "web.env includes Pangolin API key"
  assert_contains "$(cat "$web_env")" "PANGOLIN_ORG_ID" "web.env includes Pangolin org id"
  local pangolin_cfg="$ANSIBLE_DIR/roles/pangolin/templates/config.yml.j2"
  assert_contains "$(cat "$pangolin_cfg")" "disable_user_create_org: true" \
    "invitees cannot create Pangolin orgs"
}

test_exebox_web_fingerprints() {
  local role work out rc fresh old got
  role="$ANSIBLE_DIR/roles/exebox_web"
  work="$(mktemp -d)"
  fresh="$(printf 'a%.0s' {1..64})"
  old="$(printf 'b%.0s' {1..64})"
  mkdir -p "$work/w-fresh" "$work/w-bad"
  printf '%s\n' "$fresh" >"$work/w-fresh/fingerprint"
  echo "not-a-fingerprint" >"$work/w-bad/fingerprint"
  render_workers() {
    set +e
    out="$(
      cd "$ANSIBLE_DIR" &&
        ansible-playbook "$TESTS_DIR/ansible/fingerprints.yml" -i localhost, \
          -e "work_dir=$work" -e "role_dir=$role" 2>&1
    )"
    rc=$?
    set -e
    if [[ "$rc" -ne 0 ]]; then echo "$out" >&2; fi
    assert_exit 0 "$rc" "$1"
    got="$(
      python3 - "$work/incus-workers.json" <<'PY'
import json, sys
for w in json.load(open(sys.argv[1])):
    print(w["name"], w.get("fingerprint", "none"))
PY
    )"
  }

  render_workers "fingerprints converge without a workers JSON"
  assert_eq "w-fresh $fresh
w-missing none
w-bad none
w-down none
w-fleet none" "$got" "only valid worker fingerprints are written"
  assert_contains "$out" "no Incus fingerprint for w-missing" "missing fingerprint warns"

  python3 - "$work/incus-workers.json" "$old" <<'PY'
import json, sys
data = json.load(open(sys.argv[1]))
for w in data:
    w["fingerprint"] = sys.argv[2]
json.dump(data, open(sys.argv[1], "w"))
PY
  render_workers "fingerprints converge with a workers JSON"
  assert_eq "w-fresh $fresh
w-missing $old
w-bad $old
w-down $old
w-fleet $old" "$got" "worker value wins; other pins are kept"
  rm -rf "$work"

  assert_contains "$(cat "$role/tasks/config.yml")" "fingerprints.yml" \
    "dashboard config collects fingerprints"
  assert_contains "$(cat "$ANSIBLE_DIR/roles/incus/tasks/metadata.yml")" \
    "incus_fingerprint_export_path" "incus role exports fingerprint for the provisioner"
}

test_exebox_provisioner_role() {
  local defaults playbook
  defaults="$ANSIBLE_DIR/roles/exebox_provisioner/defaults/main.yml"
  playbook="$ANSIBLE_DIR/playbooks/exebox_provisioner.yml"
  assert_file_exists "$defaults"
  assert_file_exists "$playbook"
  assert_contains "$(cat "$defaults")" "exebox_provisioner_sock" "provisioner socket configured"
  assert_contains "$(cat "$defaults")" "exebox_provisioner_db_path" "provisioner SQLite path"
  assert_contains "$(cat "$defaults")" "exebox_provisioner_worker_settings_json" \
    "provisioner knows worker settings path"
  assert_contains "$(cat "$defaults")" "exebox_provisioner_compute_groups_json" \
    "provisioner knows compute groups path"
  assert_contains "$(cat "$defaults")" "exebox_provisioner_mail_json" \
    "provisioner knows mail config path"
  assert_contains "$(cat "$ANSIBLE_DIR/roles/exebox_provisioner/templates/provisioner.env.j2")" \
    "EXEBOX_DB_PATH" "provisioner env exports DB path"
  assert_contains "$(cat "$defaults")" "exebox_provisioner_proxy_port_min: 9443" \
    "provisioner proxy port min 9443"
  assert_contains "$(cat "$defaults")" "exebox_provisioner_proxy_port_max: 9452" \
    "provisioner proxy port max 9452"
  syntax_check "exebox_provisioner.yml" "exebox_provisioner"
}

main() {
  need_ansible
  echo "suite: ansible"
  run_test test_site_syntax
  run_test test_pangolin_syntax
  run_test test_newt_syntax
  run_test test_incus_syntax
  run_test test_exebox_web_syntax
  run_test test_pangolin_integration_api_templates
  run_test test_incus_preseed_template
  run_test test_incus_cli_prep
  run_test test_incus_pool_agent
  run_test test_pangolin_raw_tcp_ports_template
  run_test test_newt_version_pin
  run_test test_exebox_incus_remote_probe
  run_test test_pangolin_wildcard_acme_templates
  run_test test_exebox_web_defaults
  run_test test_exebox_web_fingerprints
  run_test test_exebox_provisioner_role
  assert_summary "ansible"
}

main "$@"
