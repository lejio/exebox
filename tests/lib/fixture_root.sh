#!/usr/bin/env bash
# Build a temporary EXEBOX_ROOT tree for bootstrap.sh unit tests.
# shellcheck disable=SC2034

# Creates dirs under $1 (or a new mktemp -d). Prints path on stdout.
# Layout mirrors repo: infra/terraform, infra/ansible/inventory/...
make_fixture_root() {
  local root="${1:-}"
  if [[ -z "$root" ]]; then
    root="$(mktemp -d "${TMPDIR:-/tmp}/exebox-test.XXXXXX")"
  fi
  mkdir -p "$root/infra/terraform/secrets"
  mkdir -p "$root/infra/ansible/inventory/group_vars/hubs"
  mkdir -p "$root/infra/scripts"
  # bootstrap.sh is invoked from the real repo; only data dirs need to exist here.
  echo "$root"
}

fixture_with_tfvars() {
  local root="$1"
  printf 'ssh_public_key = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFixture fixture@exebox"\n' \
    >"$root/infra/terraform/terraform.tfvars"
}

fixture_with_inventory() {
  local root="$1"
  cat >"$root/infra/ansible/inventory/hosts.yml" <<'EOF'
all:
  children:
    exebox:
      hosts:
        exebox-fixture:
          ansible_host: 203.0.113.99
          exebox_role: worker
          exebox_arch: amd64
EOF
}

fixture_with_pangolin_secrets() {
  local root="$1"
  # 32+ char secret required by pangolin role (bootstrap only checks file exists)
  printf 'pangolin_server_secret: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"\n' \
    >"$root/infra/ansible/inventory/group_vars/hubs/secrets.yml"
}

fixture_with_newt_api_secrets() {
  local root="$1"
  fixture_with_pangolin_secrets "$root"
  cat >>"$root/infra/ansible/inventory/group_vars/hubs/secrets.yml" <<'EOF'
pangolin_api_key: "fixture-api-key-not-real"
pangolin_org_id: "exebox"
EOF
}

# Stub bin dir: logs invocations to $STUB_LOG. Call once per test with a fresh dir.
install_command_stubs() {
  local stub_dir="$1"
  local log_file="$2"
  mkdir -p "$stub_dir"
  : >"$log_file"
  export STUB_LOG="$log_file"

  cat >"$stub_dir/terraform" <<'EOF'
#!/usr/bin/env bash
echo "terraform $*" >>"${STUB_LOG}"
exit 0
EOF

  cat >"$stub_dir/ansible-playbook" <<'EOF'
#!/usr/bin/env bash
echo "ansible-playbook $*" >>"${STUB_LOG}"
exit 0
EOF

  chmod +x "$stub_dir/terraform" "$stub_dir/ansible-playbook"
}
