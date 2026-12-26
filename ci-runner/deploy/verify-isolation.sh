#!/usr/bin/env bash
# Check from inside a real CI sandbox what a job can reach. Run as root on the
# worker, while a slot is free.
# Usage: verify-isolation.sh <hub public ip> [<other worker ip>...]
set -euo pipefail
# Some incus commands read stdin and would wait forever on an open connection.
exec </dev/null
if [[ $# -lt 1 ]]; then
  echo "usage: verify-isolation.sh <hub public ip> [<other worker ip>...]" >&2
  exit 1
fi
PROJECT=exebox-ci
BOX=ci-verify
FAILED=0
inc() { incus --project "$PROJECT" "$@"; }
trap 'inc delete --force "$BOX" >/dev/null 2>&1 || true' EXIT

KIND=()
if [[ "$(incus project get "$PROJECT" limits.virtual-machines)" != 0 ]]; then KIND=(--vm); fi
inc launch "${EXEBOX_CI_IMAGE:-ci-runner}" "$BOX" "${KIND[@]}"
for _ in $(seq 1 60); do inc exec "$BOX" -- true 2>/dev/null && break; sleep 2; done
sleep 5

probe() { inc exec "$BOX" -- timeout 5 bash -c "exec 3<>/dev/tcp/$1/$2" 2>/dev/null; }
check() { # open|blocked host port
  local got=blocked
  if probe "$2" "$3"; then got=open; fi
  if [[ "$got" == "$1" ]]; then echo "ok    $2:$3 is $got"; else echo "FAIL  $2:$3 is $got, want $1"; FAILED=1; fi
}

if [[ ${#KIND[@]} -eq 0 ]]; then
  # Root in the container must be an ordinary user on the worker.
  if inc exec "$BOX" -- awk '$1 == 0 && $2 == 0 { bad = 1 } END { exit bad }' /proc/self/uid_map; then
    echo "ok    container is unprivileged"
  else
    echo "FAIL  container root is root on the worker"
    FAILED=1
  fi
fi

check open github.com 443
check open registry.npmjs.org 443
check blocked github.com 22
check blocked 169.254.169.254 80
OWN="$(ip -4 -o addr show scope global | awk '{split($4, a, "/"); print a[1]}')"
for ip in "$@" $OWN; do
  for port in 22 80 443 8443 9443; do check blocked "$ip" "$port"; done
done
exit "$FAILED"
