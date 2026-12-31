#!/usr/bin/env bash
# Offline tests for ci-runner/ (no GitHub, no real Incus).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=../lib/assert.sh
source "$ROOT/tests/lib/assert.sh"
CI="$ROOT/ci-runner"

run_node_suite() {
  if node --test "$1"; then
    ASSERT_PASS=$((ASSERT_PASS + 1))
  else
    ASSERT_FAIL=$((ASSERT_FAIL + 1))
    echo "FAIL: $1" >&2
    return 1
  fi
}

test_service() {
  if ! command -v node >/dev/null 2>&1; then
    echo "SKIP test_service (no node)"
    return 0
  fi
  [[ -d "$CI/node_modules" ]] || (cd "$CI" && npm ci --silent --no-audit --no-fund)
  (cd "$CI" && npm run build --silent)
  run_node_suite "$ROOT/tests/ci/test_ci_unit.mjs"
  if command -v openssl >/dev/null 2>&1; then
    run_node_suite "$ROOT/tests/ci/test_ci_e2e.mjs"
  else
    echo "SKIP end-to-end (no openssl)"
  fi
}

test_scripts_parse() {
  local f
  for f in "$CI"/deploy/*.sh "$CI"/image/*.sh "$CI/image/exebox-ci-run"; do
    bash -n "$f"
    assert_exit 0 "$?" "$f parses"
  done
}

# Run worker-setup.sh with stubs that record every command and its stdin.
# Usage: setup_with_stubs <dir> <args...>; the log is <dir>/log.
setup_with_stubs() {
  local tmp="$1"
  shift
  : >"$tmp/log"
  STUB_LOG="$tmp/log" KVM_DEVICE="$tmp/c" SYSTEMD_DIR="$tmp/systemd" PATH="$tmp/bin:$PATH" \
    bash "$CI/deploy/worker-setup.sh" "$@" >/dev/null 2>&1
}

make_stubs() {
  local tmp="$1" name
  mkdir "$tmp/bin"
  cat >"$tmp/bin/incus" <<'STUB'
#!/usr/bin/env bash
echo "incus $*" >>"$STUB_LOG"
case "$*" in
  *"trust list"*"nf") printf 'exebox-ci,abc123\nlaptop,other99\n' ;;
  *edit*) cat >>"$STUB_LOG" ;;
  *" show "*) exit 1 ;;
esac
STUB
  cat >"$tmp/bin/df" <<'STUB'
#!/usr/bin/env bash
printf 'Avail\n%sG\n' "${STUB_FREE:-39}"
STUB
  # shellcheck disable=SC2016
  printf '#!/usr/bin/env bash\nexit "${STUB_BTRFS:-0}"\n' >"$tmp/bin/modinfo"
  cat >"$tmp/bin/iptables" <<'STUB'
#!/usr/bin/env bash
echo "-P FORWARD DROP"
echo "${STUB_FORWARD:--A FORWARD -j ufw-before-forward}"
echo "-A FORWARD -j REJECT --reject-with icmp-host-prohibited"
STUB
  # shellcheck disable=SC2016
  printf '#!/usr/bin/env bash\nexit "${STUB_SYSTEMCTL:-0}"\n' >"$tmp/bin/systemctl"
  for name in ufw apt-get; do
    printf '#!/usr/bin/env bash\necho "%s $*" >>"$STUB_LOG"\n' "$name" >"$tmp/bin/$name"
  done
  # shellcheck disable=SC2016
  printf '#!/usr/bin/env bash\nexit "${STUB_APPARMOR:-0}"\n' >"$tmp/bin/aa-enabled"
  cat >"$tmp/bin/ip" <<'STUB'
#!/usr/bin/env bash
case "$*" in
  *route*) echo "default via 203.0.113.1 dev eth9 proto static" ;;
  *addr*) echo "2: eth9    inet ${STUB_IP:-203.0.113.7}/24 scope global eth9" ;;
esac
STUB
  chmod +x "$tmp"/bin/*
  openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=t \
    -keyout "$tmp/k" -out "$tmp/c" 2>/dev/null
}

test_worker_setup() {
  if ! command -v openssl >/dev/null 2>&1; then
    echo "SKIP test_worker_setup (no openssl)"
    return 0
  fi
  local tmp log rc
  tmp="$(mktemp -d)"
  make_stubs "$tmp"

  setup_with_stubs "$tmp" --isolation virtual-machine --slots 2 \
    --hub-ip 198.51.100.9 --block 198.51.100.20 --cert "$tmp/c"
  log="$(cat "$tmp/log")"
  assert_contains "$log" "203.0.113.7/32,198.51.100.9/32,198.51.100.20/32" "ACL drops worker, hub and other workers"
  assert_contains "$log" "10.0.0.0/8" "ACL drops private ranges"
  assert_contains "$log" "169.254.0.0/16" "ACL drops the cloud metadata address"
  assert_contains "$log" "security.acls.default.egress.action=drop" "egress is denied by default"
  assert_contains "$log" "limits.containers=0" "VM worker allows no containers"
  assert_contains "$log" "limits.instances=2" "sandbox cap"
  assert_contains "$log" "limits.memory=8GiB" "memory cap follows the slots"
  assert_contains "$log" "restricted=true" "restricted project"
  assert_contains "$log" 'security.port_isolation: "true"' "sandboxes are isolated from each other"
  assert_contains "$log" "--projects exebox-ci --restricted" "certificate limited to the project"
  assert_contains "$log" "ufw route allow in on incusci0 out on eth9" "egress route"
  assert_not_contains "$log" "incusbr0" "sandbox bridge is untouched"

  setup_with_stubs "$tmp" --isolation container --slots 1 --hub-ip 198.51.100.9 --cert "$tmp/c"
  log="$(cat "$tmp/log")"
  assert_contains "$log" "limits.virtual-machines=0" "container worker allows no VMs"
  assert_contains "$log" "restricted.containers.privilege=isolated" "project demands isolated containers"
  assert_contains "$log" 'security.privileged: "false"' "unprivileged"
  assert_contains "$log" 'security.idmap.isolated: "true"' "own user range"
  assert_contains "$log" 'security.nesting: "false"' "no nesting"
  assert_contains "$log" "storage create exebox-ci btrfs size=30GiB" "fixed-size disk pool"
  assert_contains "$log" "pool: exebox-ci" "containers use that pool"
  # Options that Incus 7.8 forbids in a restricted project (project/permissions.go).
  local key
  for key in boot.autostart.delay boot.host_shutdown_ linux.kernel_modules limits.memory.swap \
    limits.memory.oom_priority "raw.apparmor" "raw.idmap" "raw.lxc" "raw.seccomp" \
    security.guestapi.images security.idmap.base security.idmap.size security.selinux \
    security.bpffs security.syscalls.intercept; do
    assert_not_contains "$log" "$key" "allowed in a restricted project: $key"
  done
  assert_contains "$log" "limits.cpu.allowance: 50%" "the worker's own services come first"

  # Oracle Cloud: the machine only knows its private address.
  STUB_IP=10.0.0.5 setup_with_stubs "$tmp" --isolation container --slots 1 --disk-gib 15 \
    --hub-ip 198.51.100.9 --public-ip 198.51.100.77 --cert "$tmp/c"
  log="$(cat "$tmp/log")"
  assert_contains "$log" "198.51.100.77/32" "ACL drops the worker's public address"
  assert_contains "$(cat "$tmp/systemd/netfilter-persistent.service.d/exebox-after-ufw.conf")" \
    "After=ufw.service" "UFW rules load before Oracle's"
  rm -rf "$tmp/systemd"
  STUB_SYSTEMCTL=1 setup_with_stubs "$tmp" --isolation container --slots 1 \
    --hub-ip 198.51.100.9 --cert "$tmp/c"
  assert_eq "no" "$([[ -e "$tmp/systemd" ]] && echo yes || echo no)" "no order file without netfilter-persistent"
  assert_contains "$log" "btrfs size=25GiB" "smaller pool"
  assert_contains "$log" "size: 15GiB" "smaller sandbox disk"

  # Each of these must stop before changing anything.
  local -a bad=(
    "--isolation container --slots 1 --cert $tmp/c"
    "--isolation container --slots 0 --hub-ip 198.51.100.9 --cert $tmp/c"
    "--isolation privileged --slots 1 --hub-ip 198.51.100.9 --cert $tmp/c"
    "--isolation container --slots 1 --hub-ip 198.51.100.9 --cert $tmp/c --block nonsense"
  )
  local args
  for args in "${bad[@]}"; do
    rc=0
    # shellcheck disable=SC2086
    setup_with_stubs "$tmp" $args || rc=$?
    assert_exit 1 "$rc" "refused: $args"
    assert_eq "" "$(cat "$tmp/log")" "nothing ran: $args"
  done
  rc=0
  STUB_APPARMOR=1 setup_with_stubs "$tmp" --isolation container --slots 1 \
    --hub-ip 198.51.100.9 --cert "$tmp/c" || rc=$?
  assert_exit 1 "$rc" "containers need AppArmor"
  assert_eq "" "$(cat "$tmp/log")" "nothing ran without AppArmor"
  local var
  for var in STUB_IP=10.0.0.5 STUB_FREE=37 STUB_BTRFS=1 "STUB_FORWARD=-A FORWARD -j REJECT"; do
    rc=0
    (export "${var?}"; setup_with_stubs "$tmp" --isolation container --slots 1 \
      --hub-ip 198.51.100.9 --cert "$tmp/c") || rc=$?
    assert_exit 1 "$rc" "refused with $var"
    assert_not_contains "$(cat "$tmp/log")" "create" "nothing created with $var"
  done

  # Undo touches only what the setup made.
  : >"$tmp/log"
  STUB_LOG="$tmp/log" PATH="$tmp/bin:$PATH" bash "$CI/deploy/worker-remove.sh" --yes >/dev/null 2>&1
  log="$(cat "$tmp/log")"
  assert_contains "$log" "project delete exebox-ci" "removes the project"
  assert_contains "$log" "storage delete exebox-ci" "removes the pool"
  assert_contains "$log" "config trust remove abc123" "removes the certificate"
  assert_not_contains "$log" "other99" "keeps other certificates"
  assert_contains "$log" "ufw route delete allow in on incusci0 out on eth9" "removes the UFW route"
  assert_not_contains "$log" "incusbr0" "sandbox bridge is untouched"
  rc=0
  : >"$tmp/log"
  STUB_LOG="$tmp/log" PATH="$tmp/bin:$PATH" bash "$CI/deploy/worker-remove.sh" >/dev/null 2>&1 || rc=$?
  assert_exit 1 "$rc" "removal needs --yes"
  assert_eq "" "$(cat "$tmp/log")" "nothing removed without --yes"
  rm -rf "$tmp"
}

# Values that the service and the image must agree on.
test_guest_contract() {
  local incus unit
  incus="$(cat "$CI/src/incus.ts")"
  unit="$(cat "$CI/image/exebox-ci-runner.service")"
  assert_contains "$incus" '"/home/runner/.jitconfig"' "service JIT path"
  assert_contains "$(cat "$CI/image/exebox-ci-run")" "/home/runner/.jitconfig" "guest JIT path"
  assert_contains "$incus" 'RUNNER_UID = "1001"' "service uid"
  assert_contains "$(cat "$CI/image/provision.sh")" "--uid 1001" "guest uid"
  assert_contains "$(cat "$CI/image/provision.sh")" "ARCH=arm64" "image builds on ARM"
  assert_contains "$unit" "RuntimeMaxSec=30min" "guest time limit"
  assert_contains "$unit" "poweroff" "guest powers off after the job"
}

test_add_worker() {
  if ! command -v python3 >/dev/null 2>&1; then
    echo "SKIP test_add_worker (no python3)"
    return 0
  fi
  local rc=0
  python3 "$ROOT/tests/ci/test_add_worker.py" || rc=$?
  assert_exit 0 "$rc" "add-worker.sh and its helpers"
}

main() {
  echo "suite: ci"
  run_test test_scripts_parse
  run_test test_worker_setup
  run_test test_guest_contract
  run_test test_add_worker
  run_test test_service
  assert_summary "ci"
}

main "$@"
