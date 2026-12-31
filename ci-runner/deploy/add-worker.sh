#!/usr/bin/env bash
# Add an Ubuntu machine to the CI workers, from your own machine. Safe to run again.
#
# Usage: add-worker.sh <name> <ssh target> [--slots 1] [--cpus 2] [--memory-gib 4]
#          [--disk-gib 20] [--isolation container|virtual-machine] [--prefer]
#          [--block <ip>]... [--enable-firewall] [--rebuild-image] [--hub <ssh target>]
# Example: add-worker.sh exebox-beelink me@192.168.1.50 --cpus 8 --memory-gib 16
#
# --cpus, --memory-gib and --disk-gib are per job; --slots is how many run at once.
# --prefer makes jobs try this machine first. Isolation is virtual-machine if the
# machine has KVM, else container.
#
# Needs SSH keys for both machines, sudo without a password on them, and the exebox
# CLI's config for Pangolin. Public addresses of the other workers, one per line in
# ~/.config/exebox/ci-blocked-ips, are blocked for jobs in addition to --block.
#
# The hub hears about the machine only after the isolation check has passed.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HUB=exebox-ionos-hub
ISOLATION=""
SLOTS=1
CPUS=2
MEMORY_GIB=4
DISK_GIB=20
PREFER=false
REBUILD=0
PREPARE=()
BLOCKED=()

die() { echo "error: $*" >&2; exit 1; }
step() { printf '\n== %s\n' "$*"; }
is_ip() { [[ "$1" =~ ^[0-9]+(\.[0-9]+){3}$ ]]; }

if [[ $# -lt 2 || "$1" == -* || "$2" == -* ]]; then
  sed -n '2,/^set /{/^set /d;s/^# \{0,1\}//;p}' "${BASH_SOURCE[0]}" >&2
  exit 1
fi
NAME="$1" TARGET="$2"
shift 2
while [[ $# -gt 0 ]]; do
  case "$1" in
    --slots | --cpus | --memory-gib | --disk-gib)
      [[ "${2:-}" =~ ^[1-9][0-9]*$ ]] || die "$1 must be a whole number above 0"
      case "$1" in
        --slots) SLOTS="$2" ;; --cpus) CPUS="$2" ;;
        --memory-gib) MEMORY_GIB="$2" ;; --disk-gib) DISK_GIB="$2" ;;
      esac
      shift 2 ;;
    --isolation)
      [[ "${2:-}" == container || "${2:-}" == virtual-machine ]] || die "--isolation must be container or virtual-machine"
      ISOLATION="$2"; shift 2 ;;
    --block) is_ip "${2:-}" || die "--block must be an IPv4 address"; BLOCKED+=("$2"); shift 2 ;;
    --hub) [[ -n "${2:-}" ]] || die "--hub needs a value"; HUB="$2"; shift 2 ;;
    --prefer) PREFER=true; shift ;;
    --enable-firewall) PREPARE+=(--enable-firewall); shift ;;
    --rebuild-image) REBUILD=1; shift ;;
    *) die "unknown argument '$1'" ;;
  esac
done
[[ "$NAME" =~ ^[a-z0-9][a-z0-9-]*$ ]] || die "the name may only have a-z, 0-9 and -"

# Some steps are silent for minutes, and a router or firewall may drop a quiet connection.
SSH=(ssh -o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=20)
on_worker() { "${SSH[@]}" "$TARGET" "$@"; }
on_hub() { "${SSH[@]}" "$HUB" "$@"; }
tunnel() { python3 -I "$HERE/pangolin-tunnel.py" "$@"; }

step "Checking both machines"
command -v python3 >/dev/null || die "python3 is missing here"
on_hub sudo -n test -f /etc/exebox/ci/workers.json </dev/null || die "no CI service on $HUB, or no sudo there"
HUB_IP="$(ssh -G "$HUB" | awk '$1 == "hostname" {print $2}')"
is_ip "$HUB_IP" || HUB_IP="$(getent ahostsv4 "$HUB_IP" | awk '{print $1; exit}')"
is_ip "$HUB_IP" || die "cannot find the hub's address"
FACTS="$(on_worker 'sudo -n true && . /etc/os-release && echo "$ID $(uname -m) $([ -e /dev/kvm ] && echo kvm || echo no-kvm)"' </dev/null)" ||
  die "cannot use $TARGET over SSH, or sudo there asks for a password"
read -r SYSTEM MACHINE KVM <<<"$FACTS"
[[ "$SYSTEM" == ubuntu ]] || die "$TARGET runs $SYSTEM; only Ubuntu is supported"
case "$MACHINE" in
  x86_64) ARCH=x64 ;; aarch64) ARCH=arm64 ;; *) die "unsupported architecture $MACHINE" ;;
esac
if [[ -z "$ISOLATION" ]]; then
  if [[ "$KVM" == kvm ]]; then ISOLATION=virtual-machine; else ISOLATION=container; fi
fi
LIST="${EXEBOX_CI_BLOCKED_IPS:-$HOME/.config/exebox/ci-blocked-ips}"
if [[ -f "$LIST" ]]; then
  while read -r ip _; do
    [[ -z "$ip" || "$ip" == \#* ]] && continue
    is_ip "$ip" || die "$LIST has a line that is not an IPv4 address"
    BLOCKED+=("$ip")
  done <"$LIST"
fi
echo "$NAME: $ARCH, $ISOLATION, $SLOTS job(s) with $CPUS CPUs, $MEMORY_GIB GiB memory and $DISK_GIB GiB disk each"

step "Copying the setup files"
DIR="$(on_worker mktemp -d /tmp/exebox-ci.XXXXXX </dev/null)"
[[ "$DIR" =~ ^/tmp/exebox-ci\.[A-Za-z0-9]+$ ]] || die "unexpected folder name from $TARGET"
trap 'on_worker "rm -rf $DIR" </dev/null >/dev/null 2>&1 || true' EXIT
tar -C "$HERE/.." -cf - deploy image | on_worker "tar -C $DIR -xf -"
on_hub sudo -n cat /etc/exebox/ci/exebox-ci.crt </dev/null | on_worker "cat >$DIR/exebox-ci.crt"

step "Installing Incus, the firewall and the tunnel client"
on_worker sudo -n bash "$DIR/deploy/prepare-worker.sh" --isolation "$ISOLATION" "${PREPARE[@]}" </dev/null

step "Connecting the tunnel to the hub"
if ! on_worker sudo -n test -s /etc/newt/newt.env </dev/null; then
  if tunnel has-site "$NAME"; then
    die "Pangolin has a site '$NAME', but its secret is not on $TARGET. Delete that site in Pangolin, or use another name"
  elif [[ $? != 3 ]]; then
    exit 1
  fi
  SITE="$(tunnel create-site "$NAME")"
  if ! on_worker 'sudo -n install -m 0600 /dev/stdin /etc/newt/newt.env' <<<"$SITE"; then
    tunnel delete-site "$NAME"
    die "could not store the tunnel's secret on $TARGET"
  fi
  unset SITE
fi
on_worker sudo -n systemctl enable --now newt </dev/null
PORT="$(tunnel port "$NAME")"
for _ in $(seq 1 12); do
  if tunnel online "$NAME"; then CONNECTED=1; break; fi
  sleep "${EXEBOX_CI_RETRY:-5}"
done
[[ -n "${CONNECTED:-}" ]] || die "the tunnel did not connect; see 'journalctl -u newt' on $TARGET"
echo "connected; the hub uses port $PORT"

step "Creating the isolated CI project"
PUBLIC_IP="$(on_worker curl -4fsS --max-time 15 https://checkip.amazonaws.com </dev/null)"
is_ip "$PUBLIC_IP" || die "cannot find the public address of $TARGET"
OTHERS=()
BLOCK_ARGS=()
for ip in "${BLOCKED[@]}"; do
  if [[ "$ip" != "$PUBLIC_IP" ]]; then OTHERS+=("$ip"); BLOCK_ARGS+=(--block "$ip"); fi
done
on_worker sudo -n bash "$DIR/deploy/worker-setup.sh" --isolation "$ISOLATION" --slots "$SLOTS" \
  --cpus "$CPUS" --memory-gib "$MEMORY_GIB" --disk-gib "$DISK_GIB" --hub-ip "$HUB_IP" \
  --public-ip "$PUBLIC_IP" --cert "$DIR/exebox-ci.crt" "${BLOCK_ARGS[@]}" </dev/null
FINGERPRINT="$(on_worker "sudo -n incus info | awk '/certificate_fingerprint:/ {print \$2}'" </dev/null)"
[[ "$FINGERPRINT" =~ ^[0-9a-f]{64}$ ]] || die "cannot read the Incus fingerprint"

if [[ "$REBUILD" == 1 ]] || ! on_worker "sudo -n incus --project exebox-ci image alias list --format csv | grep -q '^ci-runner,'" </dev/null; then
  step "Building the CI image (some minutes)"
  on_worker sudo -n bash "$DIR/image/build-image.sh" </dev/null
fi

step "Checking what a job can reach"
# The router too: on a home network it is the way to every other device.
GATEWAY="$(on_worker "ip -4 route show default | awk '{print \$3; exit}'" </dev/null)"
on_worker sudo -n bash "$DIR/deploy/verify-isolation.sh" "$HUB_IP" "$PUBLIC_IP" "${OTHERS[@]}" "$GATEWAY" </dev/null ||
  die "the isolation check failed, so the hub was not told about $NAME"

step "Adding it to the hub"
ORDER="$(printf '{"worker":{"name":"%s","endpoint":"https://gerbil:%s","fingerprint":"%s","arch":"%s","isolation":"%s","slots":%s},"port":%s,"prefer":%s}' \
  "$NAME" "$PORT" "$FINGERPRINT" "$ARCH" "$ISOLATION" "$SLOTS" "$PORT" "$PREFER")"
# python3 reads the order from stdin, so the program itself is an argument.
on_hub "sudo -n python3 -I -c $(printf %q "$(cat "$HERE/hub-register.py")")" <<<"$ORDER"
