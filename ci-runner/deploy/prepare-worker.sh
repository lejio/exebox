#!/usr/bin/env bash
# Install what a CI worker needs: Incus, UFW and the Newt tunnel client.
# Run as root on the worker; add-worker.sh does this. Safe to run again.
#
# Usage: prepare-worker.sh --isolation container|virtual-machine [--enable-firewall]
set -euo pipefail
exec </dev/null
export DEBIAN_FRONTEND=noninteractive

# Same version as infra/ansible/roles/newt. Checksums are from its GitHub release.
NEWT_VERSION=1.16.0
INCUS_LISTEN=127.0.0.1:8443
ISOLATION=""
ENABLE_FIREWALL=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --isolation) ISOLATION="${2:-}"; shift 2 ;;
    --enable-firewall) ENABLE_FIREWALL=1; shift ;;
    *) echo "error: unknown argument '$1'" >&2; exit 1 ;;
  esac
done
case "$(uname -m)" in
  x86_64) ARCH=amd64 NEWT_SHA256=edb2e3d68549e009efdd461939db80c8ae43915fae89de8a332f8a29e00c92a8 ;;
  aarch64) ARCH=arm64 NEWT_SHA256=2be3a8122478330471d531fcc5668519d20654550a9e6a9fa2f76b89e15de965 ;;
  *) echo "error: unsupported architecture $(uname -m)" >&2; exit 1 ;;
esac

# Turning the firewall on blocks everything except SSH, which could cut off
# services that this machine already offers.
firewall_active() { command -v ufw >/dev/null && ufw status | grep -q '^Status: active'; }
if ! firewall_active && [[ "$ENABLE_FIREWALL" == 0 ]]; then
  SSH_PORTS=" $(sshd -T 2>/dev/null | awk '$1 == "port" {print $2}' | paste -sd' ' -) "
  OTHER="$(ss -Hltn | awk '{print $4}' | grep -vE '^(127\.|\[::1\])' | sed 's/.*://' | sort -un |
    while read -r port; do [[ "$SSH_PORTS" == *" $port "* ]] || echo "$port"; done | paste -sd' ' -)"
  if [[ -n "$OTHER" ]]; then
    echo "error: the firewall is off, and turning it on would block these ports: $OTHER" >&2
    echo "Allow the ones you need with 'ufw allow <port>/tcp', then use --enable-firewall." >&2
    exit 1
  fi
fi

apt-get update -q
apt-get install -y -q ca-certificates curl openssl iptables ufw apparmor btrfs-progs

if ! command -v incus >/dev/null; then
  install -d -m 0755 /etc/apt/keyrings
  curl -fsSL --retry 3 -o /etc/apt/keyrings/zabbly.asc https://pkgs.zabbly.com/key.asc
  cat >/etc/apt/sources.list.d/zabbly-incus-stable.sources <<SOURCES
Enabled: yes
Types: deb
URIs: https://pkgs.zabbly.com/incus/stable
Suites: $(. /etc/os-release && echo "$VERSION_CODENAME")
Components: main
Architectures: ${ARCH}
Signed-By: /etc/apt/keyrings/zabbly.asc
SOURCES
  apt-get update -q
  apt-get install -y -q incus
fi
systemctl enable --now incus
LISTEN="$(incus config get core.https_address)"
if [[ -z "$LISTEN" ]]; then
  incus config set core.https_address "$INCUS_LISTEN"
elif [[ "$LISTEN" != "$INCUS_LISTEN" ]]; then
  echo "error: Incus already listens on $LISTEN, but CI needs $INCUS_LISTEN" >&2
  exit 1
fi
if [[ "$ISOLATION" == virtual-machine ]] && ! incus storage show default >/dev/null 2>&1; then
  incus storage create default dir
fi

if ! firewall_active; then
  for port in $(sshd -T | awk '$1 == "port" {print $2}'); do ufw allow "$port/tcp"; done
  ufw --force enable
fi

if [[ ! -x "/usr/local/bin/newt-$NEWT_VERSION" ]]; then
  tmp="$(mktemp)"
  curl -fsSL --retry 3 -o "$tmp" "https://github.com/fosrl/newt/releases/download/${NEWT_VERSION}/newt_linux_${ARCH}"
  echo "$NEWT_SHA256  $tmp" | sha256sum -c -
  install -m 0755 "$tmp" "/usr/local/bin/newt-$NEWT_VERSION"
  rm -f "$tmp"
fi
[[ -e /usr/local/bin/newt ]] || ln -s "newt-$NEWT_VERSION" /usr/local/bin/newt
install -d -m 0755 /etc/newt
if [[ ! -e /etc/systemd/system/newt.service ]]; then
  cat >/etc/systemd/system/newt.service <<'UNIT'
[Unit]
Description=Pangolin Newt site connector
Documentation=https://docs.pangolin.net/manage/sites/install-site
Wants=network-online.target
After=network-online.target

[Service]
Type=simple
User=root
Group=root
EnvironmentFile=/etc/newt/newt.env
ExecStart=/usr/local/bin/newt
Restart=always
RestartSec=2
UMask=0077
PrivateTmp=true

[Install]
WantedBy=multi-user.target
UNIT
  systemctl daemon-reload
fi
