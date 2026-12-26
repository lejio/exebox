#!/usr/bin/env bash
# Build the CI image. Run as root on the worker, after deploy/worker-setup.sh.
# Needs a free slot in the project, so run it while no job is running. Rebuild
# monthly: GitHub stops giving jobs to runners more than 63 days behind a newer
# release.
set -euo pipefail
# Some incus commands read stdin and would wait forever on an open connection.
exec </dev/null

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT="${EXEBOX_CI_PROJECT:-exebox-ci}"
ALIAS="${EXEBOX_CI_IMAGE:-ci-runner}"
BASE="${EXEBOX_CI_BASE_IMAGE:-images:ubuntu/26.04/cloud}"
BOX=ci-image-build

inc() { incus --project "$PROJECT" "$@"; }
cleanup() { inc delete --force "$BOX" >/dev/null 2>&1 || true; }
trap cleanup EXIT
cleanup

# The project allows one kind of sandbox. Build the image as that kind.
KIND=()
if [[ "$(inc project get "$PROJECT" limits.virtual-machines)" != 0 ]]; then KIND=(--vm); fi
inc launch "$BASE" "$BOX" "${KIND[@]}"
for _ in $(seq 1 60); do
  if inc exec "$BOX" -- true 2>/dev/null; then break; fi
  sleep 2
done
inc exec "$BOX" -- cloud-init status --wait || true

inc file push "$HERE/exebox-ci-runner.service" "$BOX/etc/systemd/system/exebox-ci-runner.service" --mode 0644
inc file push "$HERE/exebox-ci-run" "$BOX/usr/local/bin/exebox-ci-run" --mode 0755
inc file push "$HERE/provision.sh" "$BOX/root/provision.sh" --mode 0700
inc exec "$BOX" -- bash /root/provision.sh
inc exec "$BOX" -- rm /root/provision.sh

inc stop "$BOX"
inc publish "$BOX" --alias "$ALIAS" --reuse
echo "image '$ALIAS' is ready in project '$PROJECT'"
