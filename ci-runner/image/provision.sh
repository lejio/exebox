#!/usr/bin/env bash
# Runs as root inside the image build sandbox. Called by build-image.sh.
set -euo pipefail

RUNNER_VERSION=2.339.1
NODE_VERSION=22.24.0
case "$(uname -m)" in
  x86_64)
    ARCH=x64
    RUNNER_SHA256=54f810059f43463d2caf9d57fec2fc04fab8f57fd207c6d77be57ff7f07ba11f
    NODE_SHA256=d97f6cf3dcda8aac8401ffc168b0e6b6debb387a10816752e40e4bc88de33fa2
    ;;
  aarch64)
    ARCH=arm64
    RUNNER_SHA256=e281e58381a03c67a5f4387b0323ac57c879e24872a46e14570b1ef0690f49d0
    NODE_SHA256=2c80687029b236cb3db838be270e061391b6cee0bf32ac9aa303a3f15c405152
    ;;
  *) echo "error: unsupported architecture $(uname -m)" >&2; exit 1 ;;
esac

export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y build-essential ca-certificates curl git jq python3 unzip xz-utils zstd

fetch() { # url sha256 file
  curl -fsSL --retry 3 -o "$3" "$1"
  echo "$2  $3" | sha256sum -c -
}
work="$(mktemp -d)"

# No sudo and no password: jobs run as an ordinary user.
useradd --create-home --uid 1001 --shell /bin/bash runner

fetch "https://github.com/actions/runner/releases/download/v${RUNNER_VERSION}/actions-runner-linux-${ARCH}-${RUNNER_VERSION}.tar.gz" \
  "$RUNNER_SHA256" "$work/runner.tgz"
mkdir -p /opt/actions-runner
tar -xzf "$work/runner.tgz" -C /opt/actions-runner
/opt/actions-runner/bin/installdependencies.sh

# Laid out as a tool cache so actions/setup-node finds it without a download.
node_dir="/opt/hostedtoolcache/node/${NODE_VERSION}/${ARCH}"
fetch "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-${ARCH}.tar.xz" \
  "$NODE_SHA256" "$work/node.txz"
mkdir -p "$node_dir"
tar -xJf "$work/node.txz" -C "$node_dir" --strip-components=1
touch "${node_dir}.complete"
ln -s "$node_dir"/bin/{node,npm,npx} /usr/local/bin/
printf 'RUNNER_TOOL_CACHE=/opt/hostedtoolcache\nAGENT_TOOLSDIRECTORY=/opt/hostedtoolcache\n' \
  >/opt/actions-runner/.env
chown -R runner:runner /opt/actions-runner /opt/hostedtoolcache

chmod 0755 /usr/local/bin/exebox-ci-run
systemctl daemon-reload

# Fail the build now, not the first job, if something is missing.
su runner -c 'cd /opt/actions-runner && ./bin/Runner.Listener --version && node --version && git --version'

# Background updates would compete with the job.
systemctl disable --now apt-daily.timer apt-daily-upgrade.timer unattended-upgrades.service || true

# Each sandbox must get its own identity and DHCP lease.
rm -rf "$work" /etc/ssh/ssh_host_* /root/.ssh /home/*/.ssh
apt-get clean
cloud-init clean --logs --machine-id
sync
