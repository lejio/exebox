#!/usr/bin/env bash
# Offline CLI suite — cargo test for the Rust exebox binary.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=../lib/assert.sh
source "$ROOT/tests/lib/assert.sh"

test_cli_crate_layout() {
  assert_file_exists "$ROOT/cli/Cargo.toml" "cli Cargo.toml exists"
  assert_file_exists "$ROOT/cli/src/main.rs" "cli main.rs exists"
  assert_contains "$(cat "$ROOT/cli/Cargo.toml")" 'name = "exebox"' "package name is exebox"
  assert_contains "$(cat "$ROOT/cli/src/main.rs")" "Commands" "clap Commands enum present"
}

test_cli_agents_doc() {
  assert_file_exists "$ROOT/.agents/CLI/OVERVIEW.md" "CLI agent overview exists"
  assert_contains "$(cat "$ROOT/.agents/CLI/OVERVIEW.md")" "ProxyCommand" "docs mention ProxyCommand SSH"
  assert_contains "$(cat "$ROOT/.agents/CLI/OVERVIEW.md")" "container" "docs mention container fallback"
  assert_contains "$(cat "$ROOT/.agents/CLI/OVERVIEW.md")" "limits.memory" \
    "docs document limits.memory"
  assert_contains "$(cat "$ROOT/.agents/CLI/OVERVIEW.md")" "1GiB" \
    "docs document 1GiB RAM default"
  assert_contains "$(cat "$ROOT/.agents/CLI/OVERVIEW.md")" "--memory" \
    "docs document --memory size flag"
  assert_contains "$(cat "$ROOT/.agents/CLI/OVERVIEW.md")" "2GiB" \
    "docs document optional 2GiB RAM"
  assert_contains "$(cat "$ROOT/.agents/CLI/OVERVIEW.md")" "shared pool" \
    "docs document shared CPU pool"
  assert_contains "$(cat "$ROOT/.agents/CLI/OVERVIEW.md")" "exebox execute" \
    "docs document execute"
  assert_contains "$(cat "$ROOT/.agents/CLI/OVERVIEW.md")" "exebox/base/" \
    "docs document base alias namespace"
  assert_contains "$(cat "$ROOT/.agents/CLI/OVERVIEW.md")" "ephemeral" \
    "docs document ephemeral execute"
  assert_contains "$(cat "$ROOT/.agents/CLI/OVERVIEW.md")" "claim warm" \
    "docs document ephemeral warm claim"
  assert_contains "$(cat "$ROOT/.agents/CLI/OVERVIEW.md")" "warm" \
    "docs document warm pool"
  assert_contains "$(cat "$ROOT/.agents/CLI/OVERVIEW.md")" "ssh_ready" \
    "docs document warm ssh_ready fast path"
  assert_contains "$(cat "$ROOT/.agents/CLI/OVERVIEW.md")" "in parallel" \
    "docs document parallel worker discovery"
  assert_contains "$(cat "$ROOT/.agents/CLI/OVERVIEW.md")" "Finished [" \
    "docs document execute Finished timing"
  assert_contains "$(cat "$ROOT/.agents/CLI/OVERVIEW.md")" "Guest HTTPS" \
    "docs document guest HTTPS"
  assert_file_exists "$ROOT/.agents/INCUS/POOL.md" "warm pool agent doc exists"
  assert_contains "$(cat "$ROOT/.agents/INCUS/POOL.md")" "operator_pubkey" \
    "pool docs mention operator_pubkey pre-bake"
  assert_contains "$(cat "$ROOT/.agents/INCUS/POOL.md")" "ssh_ready" \
    "pool docs mention ssh_ready marker"
}

test_cli_warm_pool_bits() {
  assert_file_exists "$ROOT/cli/src/capacity.rs" "capacity module exists"
  assert_file_exists "$ROOT/cli/src/pool.rs" "pool module exists"
  assert_file_exists "$ROOT/cli/src/resolve.rs" "resolve module exists"
  assert_contains "$(cat "$ROOT/cli/src/main.rs")" "mod capacity" "main wires capacity"
  assert_contains "$(cat "$ROOT/cli/src/main.rs")" "mod pool" "main wires pool"
  assert_contains "$(cat "$ROOT/cli/src/main.rs")" "mod resolve" "main wires resolve"
  assert_contains "$(cat "$ROOT/cli/src/cmd/up.rs")" "claim_warm" "up claims warm instances"
  assert_contains "$(cat "$ROOT/cli/src/cmd/up.rs")" "kick_pool_agent_detached" "up kicks pool refill detached"
  assert_contains "$(cat "$ROOT/cli/src/cmd/up.rs")" "JoinSet" "up discovers workers in parallel"
  assert_contains "$(cat "$ROOT/cli/src/cmd/up.rs")" "discover_worker" \
    "up uses shared discover_worker"
  assert_contains "$(cat "$ROOT/cli/src/discover.rs")" "pub async fn discover_worker" \
    "shared discover module exports discover_worker"
  assert_contains "$(cat "$ROOT/cli/src/main.rs")" "mod discover" "main wires discover"
  assert_contains "$(cat "$ROOT/cli/src/cmd/execute.rs")" "JoinSet" \
    "execute discovers workers in parallel"
  assert_contains "$(cat "$ROOT/cli/src/cmd/execute.rs")" "discover_worker" \
    "execute uses shared discover_worker"
  assert_contains "$(cat "$ROOT/cli/src/cmd/up.rs")" "guest_ipv4" "warm claim uses single IP fetch"
  assert_contains "$(cat "$ROOT/cli/src/cmd/up.rs")" "inject_authorized_key_once" \
    "warm fallback uses one-shot key inject"
  assert_contains "$(cat "$ROOT/cli/src/cmd/up.rs")" "is_ssh_ready" \
    "warm path checks ssh_ready marker"
  assert_contains "$(cat "$ROOT/cli/src/pool.rs")" "patch_instance_config" \
    "claim_warm patches markers without rename"
  assert_not_contains "$(cat "$ROOT/cli/src/cmd/up.rs")" "rename_instance" \
    "claim does not rename Incus instances"
  assert_contains "$(cat "$ROOT/cli/src/cmd/up.rs")" "new_instance_id" \
    "cold create uses opaque ebx ids"
  assert_contains "$(cat "$ROOT/cli/src/pool.rs")" "pub async fn claim_warm" \
    "pool module exports claim_warm"
  assert_contains "$(cat "$ROOT/cli/src/cmd/execute.rs")" "claim_warm" \
    "ephemeral execute claims warm stock"
  assert_contains "$(cat "$ROOT/cli/src/cmd/execute.rs")" "has_warm" \
    "ephemeral execute prefers workers with warm stock"
  assert_contains "$(cat "$ROOT/cli/src/cmd/execute.rs")" "kick_pool_agent_detached" \
    "ephemeral execute kicks pool refill when stock empty"
  assert_contains "$(cat "$ROOT/cli/src/incus/client.rs")" "patch_instance_config" \
    "client can patch config after claim"
  assert_contains "$(cat "$ROOT/cli/src/incus/client.rs")" "guest_ipv4" \
    "client has single-shot guest_ipv4"
  assert_contains "$(cat "$ROOT/cli/src/guest_setup.rs")" "kick_pool_agent_detached" \
    "guest_setup can kick pool agent detached"
  assert_contains "$(cat "$ROOT/cli/src/guest_setup.rs")" "inject_authorized_key_once" \
    "guest_setup has inject-once for warm fallback"
  assert_contains "$(cat "$ROOT/cli/src/pool.rs")" "is_ssh_ready" \
    "pool module detects ssh_ready"
  assert_contains "$(cat "$ROOT/cli/src/name.rs")" 'warm-' \
    "name validation reserves warm- prefix"
  assert_contains "$(cat "$ROOT/cli/src/name.rs")" 'ebx-' \
    "name validation reserves ebx- prefix"
  assert_contains "$(cat "$ROOT/infra/ansible/roles/incus/files/pool-agent.py")" \
    'ebx-' "pool agent creates ebx- instances"
  assert_contains "$(cat "$ROOT/infra/ansible/roles/incus/files/pool-agent.py")" \
    "ssh_ready" "pool agent sets ssh_ready when key baked"
  assert_contains "$(cat "$ROOT/infra/ansible/roles/incus/files/pool-agent.py")" \
    "operator_pubkey" "pool agent reads operator_pubkey"
}

test_cli_execute_bases_layout() {
  assert_file_exists "$ROOT/cli/src/cmd/execute.rs" "execute command exists"
  assert_file_exists "$ROOT/cli/src/cmd/save.rs" "save command exists"
  assert_file_exists "$ROOT/cli/src/cmd/bases.rs" "bases command exists"
  assert_file_exists "$ROOT/cli/src/guest_exec.rs" "guest_exec helper exists"
  assert_file_exists "$ROOT/cli/src/base_alias.rs" "base_alias helper exists"
  assert_contains "$(cat "$ROOT/cli/src/main.rs")" "Execute" "main wires Execute"
  assert_contains "$(cat "$ROOT/cli/src/main.rs")" "Save" "main wires Save"
  assert_contains "$(cat "$ROOT/cli/src/main.rs")" "Bases" "main wires Bases"
  assert_contains "$(cat "$ROOT/cli/src/incus/client.rs")" "ImageSource::Local" \
    "client supports local image source"
  assert_contains "$(cat "$ROOT/cli/src/incus/client.rs")" "ephemeral" \
    "client supports ephemeral create"
  assert_contains "$(cat "$ROOT/cli/src/incus/client.rs")" "First-boot reboot blip" \
    "wait_ready tolerates first-boot Stopped"
  assert_not_contains "$(cat "$ROOT/cli/src/incus/client.rs")" \
    'status.eq_ignore_ascii_case("Stopped")
                        || status.eq_ignore_ascii_case("Error")' \
    "wait_ready no longer hard-fails Stopped with Error"
  assert_contains "$(cat "$ROOT/cli/src/cmd/execute.rs")" "ephemeral: false" \
    "execute one-shot does not set Incus ephemeral (survives guest reboot)"
  assert_contains "$(cat "$ROOT/cli/src/cmd/execute.rs")" 'Executing on' \
    "execute prints Executing on <target>"
  assert_contains "$(cat "$ROOT/cli/src/cmd/execute.rs")" 'Finished [' \
    "execute prints Finished with elapsed time"
  assert_contains "$(cat "$ROOT/cli/src/guest_exec.rs")" '"-q"' \
    "guest exec uses ssh -q to hide Connection closed"
  assert_contains "$(cat "$ROOT/cli/src/cmd/up.rs")" "from" "up supports --from"
  assert_file_exists "$ROOT/cli/src/pangolin.rs" "pangolin guest HTTPS module"
  assert_contains "$(cat "$ROOT/cli/src/main.rs")" "mod pangolin" "main wires pangolin"
  assert_contains "$(cat "$ROOT/cli/src/cmd/up.rs")" "GuestHttpsClient" \
    "up ensures guest HTTPS via Pangolin"
  assert_contains "$(cat "$ROOT/cli/src/cmd/down.rs")" "GuestHttpsClient" \
    "down deletes guest HTTPS resource"
  assert_file_exists "$ROOT/cli/src/cmd/https.rs" "https command module"
  assert_contains "$(cat "$ROOT/cli/src/main.rs")" "Commands::Https" \
    "main wires https subcommand"
  assert_contains "$(cat "$ROOT/.agents/CLI/OVERVIEW.md")" "exebox https" \
    "docs document exebox https for existing sandboxes"
  assert_file_exists "$ROOT/cli/src/cmd/deploy.rs" "deploy command module"
  assert_file_exists "$ROOT/cli/src/cmd/share.rs" "share command module"
  assert_contains "$(cat "$ROOT/cli/src/main.rs")" "Commands::Deploy" "main wires deploy"
  assert_contains "$(cat "$ROOT/cli/src/main.rs")" "Commands::Share" "main wires share"
  assert_contains "$(cat "$ROOT/.agents/CLI/OVERVIEW.md")" "exebox deploy" \
    "docs document exebox deploy"
  assert_contains "$(cat "$ROOT/cli/src/config.rs")" "guest_http_port" \
    "config has guest_http_port"
  assert_contains "$(cat "$ROOT/cli/src/name.rs")" "is_reserved_guest_subdomain" \
    "name validation rejects hub subdomains"
}

test_incus_cli_ansible_bits() {
  local defaults tasks profile client
  defaults="$ROOT/infra/ansible/roles/incus/defaults/main.yml"
  tasks="$ROOT/infra/ansible/roles/incus/tasks"
  profile="$tasks/profile.yml"
  client="$ROOT/cli/src/incus/client.rs"
  assert_contains "$(cat "$defaults")" "incus_profile_name: exebox" "defaults define exebox profile"
  assert_contains "$(cat "$defaults")" "incus_images_remote_name: images" "defaults define images remote"
  assert_contains "$(cat "$defaults")" "incus_limits_memory: 1GiB" "defaults set 1GiB sandbox RAM"
  assert_file_exists "$tasks/images.yml" "images.yml task exists"
  assert_file_exists "$profile" "profile.yml task exists"
  assert_contains "$(cat "$profile")" "limits.memory=" "profile sets limits.memory"
  assert_not_contains "$(cat "$profile")" "limits.cpu" "profile does not hard-cap CPU"
  assert_contains "$(cat "$tasks/metadata.yml")" "ssh_jump" "metadata writes ssh_jump"
  assert_contains "$(cat "$ROOT/cli/src/memory.rs")" 'DEFAULT_LIMITS_MEMORY: &str = "1GiB"' \
    "CLI default memory constant is 1GiB"
  assert_contains "$(cat "$client")" '"limits.memory": opts.limits_memory' \
    "CLI create_instance sets limits.memory from opts"
  assert_file_exists "$ROOT/cli/src/memory.rs" "memory parse module exists"
  assert_contains "$(cat "$ROOT/cli/src/cmd/up.rs")" "memory:" \
    "up supports --memory"
  assert_contains "$(cat "$ROOT/cli/src/cmd/execute.rs")" "memory:" \
    "execute supports --memory"
  assert_contains "$(cat "$ROOT/cli/src/cmd/up.rs")" "allows_warm_claim" \
    "up skips warm claim for larger memory"
}

test_cli_unit() {
  if ! command -v cargo >/dev/null 2>&1; then
    echo "  (skip cargo test — cargo not on PATH)"
    return 0
  fi
  if cargo test --manifest-path "$ROOT/cli/Cargo.toml" --quiet; then
    ASSERT_PASS=$((ASSERT_PASS + 1))
  else
    ASSERT_FAIL=$((ASSERT_FAIL + 1))
    echo "FAIL: cargo test --manifest-path cli/Cargo.toml" >&2
    return 1
  fi
}

run_test test_cli_crate_layout
run_test test_cli_agents_doc
run_test test_cli_execute_bases_layout
run_test test_cli_warm_pool_bits
run_test test_incus_cli_ansible_bits
run_test test_cli_unit

assert_summary "cli"
