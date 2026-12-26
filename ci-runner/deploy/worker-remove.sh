#!/usr/bin/env bash
# Undo worker-setup.sh and build-image.sh. Run as root on the worker.
# Deletes only the exebox-ci project, its sandboxes and images, and what was
# made for it. Leaves the btrfs-progs package and the
# firewall start order, which also helps the other sandboxes.
# Usage: worker-remove.sh --yes
set -euo pipefail
if [[ "${1:-}" != --yes ]]; then
  echo "This deletes the CI project and its sandboxes, stopping any running job." >&2
  echo "usage: $0 --yes" >&2
  exit 1
fi

PROJECT=exebox-ci
BRIDGE=incusci0
step() { echo "+ $*"; "$@" || echo "  not removed (already gone?)" >&2; }

# The hub loses access first, so it cannot create anything meanwhile.
incus config trust list --format csv --columns nf | while IFS=, read -r name fingerprint; do
  if [[ "$name" == exebox-ci ]]; then step incus config trust remove "$fingerprint"; fi
done
{ incus --project "$PROJECT" list --format csv --columns n || true; } | while read -r name; do
  step incus --project "$PROJECT" delete --force "$name" </dev/null
done
{ incus --project "$PROJECT" image list --format csv --columns f || true; } | while read -r image; do
  step incus --project "$PROJECT" image delete "$image" </dev/null
done
step incus project delete "$PROJECT"
step incus network delete "$BRIDGE"
step incus network acl delete exebox-ci
step incus storage delete exebox-ci

# Leaves exebox-after-ufw.conf in place: the other sandboxes need it as well.
UPLINK="$(ip -4 route show default | awk '{print $5; exit}')"
step ufw delete allow in on "$BRIDGE" to any port 67 proto udp
step ufw route delete allow in on "$BRIDGE" out on "$UPLINK"
