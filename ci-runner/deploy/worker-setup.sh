#!/usr/bin/env bash
# Create the isolated CI project on an Incus worker. Run as root on the worker.
# Safe to run again. Does not touch the default project or incusbr0.
#
# Usage: worker-setup.sh --isolation container|virtual-machine --slots <jobs>
#          --hub-ip <public ip> --cert <exebox-ci.crt>
#          [--public-ip <this worker's public ip>] [--block <other worker ip>]...
#          [--cpus 2] [--memory-gib 4] [--disk-gib 20]
#
# --public-ip is needed when the provider gives the machine only a private
# address, as Oracle Cloud does. Undo everything with worker-remove.sh.
set -euo pipefail
# Some incus commands read stdin and would wait forever on an open connection.
exec </dev/null

PROJECT=exebox-ci
BRIDGE=incusci0
SUBNET_GATEWAY=10.78.0.1/24
ACL=exebox-ci
HUB_IP=""
CERT=""
ISOLATION=""
SLOTS=""
CPUS=2
MEMORY_GIB=4
DISK_GIB=20
OTHERS=""
PUBLIC_IP=""
# Kept free on the worker's own disk, for the image build, updates and logs.
RESERVE_GIB=8

is_ip() { [[ "$1" =~ ^[0-9]+(\.[0-9]+){3}$ ]]; }
is_count() { [[ "$1" =~ ^[1-9][0-9]*$ ]]; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --hub-ip) HUB_IP="${2:-}"; shift 2 ;;
    --cert) CERT="${2:-}"; shift 2 ;;
    --isolation) ISOLATION="${2:-}"; shift 2 ;;
    --slots) SLOTS="${2:-}"; shift 2 ;;
    --cpus) CPUS="${2:-}"; shift 2 ;;
    --memory-gib) MEMORY_GIB="${2:-}"; shift 2 ;;
    --disk-gib) DISK_GIB="${2:-}"; shift 2 ;;
    --public-ip)
      if ! is_ip "${2:-}"; then echo "error: --public-ip must be an IPv4 address" >&2; exit 1; fi
      PUBLIC_IP="$2"; shift 2 ;;
    --block)
      if ! is_ip "${2:-}"; then echo "error: --block must be an IPv4 address" >&2; exit 1; fi
      OTHERS+=",$2/32"; shift 2 ;;
    *) echo "error: unknown argument '$1' (usage is at the top of this script)" >&2; exit 1 ;;
  esac
done
if ! is_count "$SLOTS" || ! is_count "$CPUS" || ! is_count "$MEMORY_GIB" || ! is_count "$DISK_GIB"; then
  echo "error: --slots, --cpus, --memory-gib and --disk-gib must be whole numbers above 0" >&2
  exit 1
fi
if ! is_ip "$HUB_IP"; then
  echo "error: --hub-ip must be an IPv4 address" >&2
  exit 1
fi
if [[ ! -f "$CERT" ]]; then
  echo "error: --cert file not found" >&2
  exit 1
fi

# What differs between the two kinds of sandbox.
case "$ISOLATION" in
  virtual-machine)
    if [[ ! -e "${KVM_DEVICE:-/dev/kvm}" ]]; then
      echo "error: this worker has no KVM; use --isolation container" >&2
      exit 1
    fi
    CONTAINERS=0 VMS="$SLOTS" POOL=default
    EXTRA_CONFIG=""
    ;;
  container)
    # Containers share this kernel, and AppArmor is part of what confines them.
    if ! aa-enabled --quiet; then
      echo "error: AppArmor is not enabled on this worker" >&2
      exit 1
    fi
    CONTAINERS="$SLOTS" VMS=0 POOL=exebox-ci
    if ! modinfo btrfs >/dev/null 2>&1; then
      echo "error: this kernel has no btrfs module" >&2
      exit 1
    fi
    # The pool file grows up to this size. Room for one copy of the image
    # beside the sandboxes is included.
    POOL_GIB="$((SLOTS * DISK_GIB + 10))"
    if ! incus storage show "$POOL" >/dev/null 2>&1; then
      FREE_GIB="$(df -BG --output=avail /var/lib/incus | tail -1 | tr -dc 0-9)"
      if ((FREE_GIB < POOL_GIB + RESERVE_GIB)); then
        echo "error: ${FREE_GIB} GiB free, but the pool needs ${POOL_GIB} and ${RESERVE_GIB} must stay free; lower --disk-gib" >&2
        exit 1
      fi
    fi
    # Incus forbids limits.memory.swap in a restricted project, so it is not set.
    # allowance: half the default CPU weight. A job uses idle CPUs fully, but
    # incusd, Newt and other sandboxes come first when they need them.
    EXTRA_CONFIG='  security.privileged: "false"
  security.nesting: "false"
  security.idmap.isolated: "true"
  limits.cpu.allowance: 50%
  limits.processes: "4096"'
    ;;
  *)
    echo "error: --isolation must be container or virtual-machine" >&2
    exit 1
    ;;
esac

UPLINK="$(ip -4 route show default | awk '{print $5; exit}')"
OWN_IPS="$(ip -4 -o addr show scope global | awk '{split($4, a, "/"); print a[1] "/32"}' | paste -sd, -)"
if [[ -z "$UPLINK" || -z "$OWN_IPS" ]]; then
  echo "error: could not find this worker's uplink and addresses" >&2
  exit 1
fi
# Behind NAT the machine does not know its public address, so it would be missing
# from the blocked list.
PRIVATE='^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.|100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.)'
if [[ -z "$PUBLIC_IP" ]] && ! tr , '\n' <<<"$OWN_IPS" | grep -qvE "$PRIVATE"; then
  echo "error: this machine only has private addresses; pass --public-ip" >&2
  exit 1
fi
if [[ -n "$PUBLIC_IP" ]]; then OTHERS+=",${PUBLIC_IP}/32"; fi

# Oracle's images load their own rules, ending in "reject all forwarding", beside
# UFW. Whichever starts first at boot wins, and if it is Oracle's, sandboxes have
# no network.
if [[ "$(iptables -S FORWARD | grep -m1 '^-A')" == *"-j REJECT"* ]]; then
  echo "error: a REJECT rule comes before UFW in the FORWARD chain, so sandboxes would have no network" >&2
  exit 1
fi
if systemctl cat netfilter-persistent.service >/dev/null 2>&1; then
  ORDER_DIR="${SYSTEMD_DIR:-/etc/systemd/system}/netfilter-persistent.service.d"
  mkdir -p "$ORDER_DIR"
  printf '# Written by exebox worker-setup.sh: UFW rules must come first.\n[Unit]\nAfter=ufw.service\n' \
    >"$ORDER_DIR/exebox-after-ufw.conf"
  systemctl daemon-reload
fi

# Everything a job must not reach: private, shared, link-local, loopback,
# multicast and reserved ranges, then this worker and the hub.
BLOCKED="0.0.0.0/8,10.0.0.0/8,100.64.0.0/10,127.0.0.0/8,169.254.0.0/16,172.16.0.0/12"
BLOCKED+=",192.168.0.0/16,198.18.0.0/15,224.0.0.0/4,240.0.0.0/4,${OWN_IPS},${HUB_IP}/32${OTHERS}"

incus network acl show "$ACL" >/dev/null 2>&1 || incus network acl create "$ACL"
# Incus applies drop rules before allow rules. Unmatched traffic is dropped.
incus network acl edit "$ACL" <<YAML
description: Exebox CI sandboxes - public web and DNS only
ingress: []
egress:
  - action: drop
    destination: ${BLOCKED}
    state: enabled
  - action: allow
    protocol: tcp
    destination_port: "80,443"
    state: enabled
  - action: allow
    protocol: udp
    destination: 1.1.1.1/32,8.8.8.8/32
    destination_port: "53"
    state: enabled
  - action: allow
    protocol: tcp
    destination: 1.1.1.1/32,8.8.8.8/32
    destination_port: "53"
    state: enabled
YAML

incus network show "$BRIDGE" >/dev/null 2>&1 ||
  incus network create "$BRIDGE" --type=bridge ipv4.address="$SUBNET_GATEWAY" ipv4.nat=true ipv6.address=none
incus network set "$BRIDGE" raw.dnsmasq="dhcp-option=6,1.1.1.1,8.8.8.8"
incus network set "$BRIDGE" security.acls="$ACL"
incus network set "$BRIDGE" security.acls.default.ingress.action=drop
incus network set "$BRIDGE" security.acls.default.egress.action=drop

# The default "dir" pool cannot limit a container's disk use. This one is a
# single file of fixed size, so CI can never fill the worker's disk.
if [[ "$POOL" == exebox-ci ]] && ! incus storage show "$POOL" >/dev/null 2>&1; then
  if ! command -v mkfs.btrfs >/dev/null; then
    apt-get update
    apt-get install -y btrfs-progs
  fi
  incus storage create "$POOL" btrfs size="${POOL_GIB}GiB"
fi

incus project show "$PROJECT" >/dev/null 2>&1 ||
  incus project create "$PROJECT" -c features.images=true -c features.profiles=true -c features.storage.volumes=true
# The profile comes first: limits need every instance to have matching values.
incus --project "$PROJECT" profile edit default <<YAML
description: One CI job per sandbox
config:
  boot.autostart: "false"
  limits.cpu: "${CPUS}"
  limits.memory: ${MEMORY_GIB}GiB
  security.guestapi: "false"
${EXTRA_CONFIG}
devices:
  root:
    type: disk
    path: /
    pool: ${POOL}
    size: ${DISK_GIB}GiB
  eth0:
    type: nic
    name: eth0
    network: ${BRIDGE}
    security.ipv4_filtering: "true"
    security.mac_filtering: "true"
    security.port_isolation: "true"
YAML
incus project set "$PROJECT" limits.instances="$SLOTS"
incus project set "$PROJECT" limits.virtual-machines="$VMS"
incus project set "$PROJECT" limits.containers="$CONTAINERS"
incus project set "$PROJECT" limits.cpu="$((SLOTS * CPUS))"
incus project set "$PROJECT" limits.memory="$((SLOTS * MEMORY_GIB))GiB"
incus project set "$PROJECT" restricted.containers.privilege=isolated
incus project set "$PROJECT" restricted.networks.access="$BRIDGE"
incus project set "$PROJECT" restricted=true

# UFW denies by default. Sandboxes need DHCP from the bridge and a way out.
ufw allow in on "$BRIDGE" to any port 67 proto udp
ufw route allow in on "$BRIDGE" out on "$UPLINK"

FINGERPRINT="$(openssl x509 -in "$CERT" -noout -fingerprint -sha256 | cut -d= -f2 | tr -d : | tr 'A-F' 'a-f')"
if ! incus config trust list --format csv --columns f | grep -q "^${FINGERPRINT:0:12}"; then
  incus config trust add-certificate "$CERT" --name exebox-ci --projects "$PROJECT" --restricted
fi

echo "worker is ready; Incus server fingerprint: $(incus info | awk '/certificate_fingerprint:/ {print $2}')"
