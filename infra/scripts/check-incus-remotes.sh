#!/usr/bin/env bash
# Probe Incus remotes the dashboard uses (https://gerbil:<port>/1.0 with mTLS).
# Exit 1 if any worker fails N consecutive checks (default 2).
set -euo pipefail

WORKERS_FILE="${INCUS_WORKERS_FILE:-/etc/exebox/incus-workers.json}"
CERT="${INCUS_CLIENT_CERT:-/etc/exebox/incus-client/exebox-web.crt}"
KEY="${INCUS_CLIENT_KEY:-/etc/exebox/incus-client/exebox-web.key}"
STATE_DIR="${EXEBOX_REMOTE_STATE_DIR:-/var/lib/exebox/incus-remotes}"
LOG_FILE="${EXEBOX_REMOTE_LOG:-/var/log/exebox/incus-remotes.log}"
FAIL_THRESHOLD="${EXEBOX_REMOTE_FAIL_THRESHOLD:-2}"
TIMEOUT="${EXEBOX_REMOTE_TIMEOUT:-8}"

usage() {
  cat <<'EOF'
Usage: check-incus-remotes.sh

  mTLS GET /1.0 against each worker in INCUS_WORKERS_FILE.
  Consecutive failures are stored under /var/lib/exebox/incus-remotes.
  Logs to /var/log/exebox/incus-remotes.log.
EOF
}

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  usage
  exit 0
fi

log() {
  local line
  line="$(date -u +'%Y-%m-%dT%H:%M:%SZ') $*"
  mkdir -p "$(dirname "$LOG_FILE")"
  printf '%s\n' "$line" | tee -a "$LOG_FILE" >/dev/null
  printf '%s\n' "$line" >&2
}

if [[ ! -f "$WORKERS_FILE" ]]; then
  log "FAIL missing workers file $WORKERS_FILE"
  exit 1
fi
if [[ ! -f "$CERT" || ! -f "$KEY" ]]; then
  log "FAIL missing client cert/key $CERT $KEY"
  exit 1
fi

mkdir -p "$STATE_DIR"

mapfile -t rows < <(python3 - "$WORKERS_FILE" <<'PY'
import json, sys, os, re
path = sys.argv[1]
data = json.load(open(path))
if not isinstance(data, list):
    raise SystemExit("INCUS_WORKERS_FILE must be a JSON array")
# Host systemd cannot resolve Docker DNS "gerbil"; rewrite to loopback.
# Override with EXEBOX_REMOTE_GERBIL_HOST (e.g. gerbil when run inside the container).
rewrite_host = os.environ.get("EXEBOX_REMOTE_GERBIL_HOST", "127.0.0.1")
for w in data:
    name = str(w.get("name") or "")
    endpoint = str(w.get("endpoint") or "").rstrip("/")
    if name and endpoint:
        endpoint = re.sub(
            r"(https?://)gerbil(?=[:/]|$)",
            lambda m: m.group(1) + rewrite_host,
            endpoint,
        )
        print(f"{name}\t{endpoint}")
PY
)

if [[ ${#rows[@]} -eq 0 ]]; then
  log "FAIL no workers in $WORKERS_FILE"
  exit 1
fi

overall=0
for row in "${rows[@]}"; do
  name="${row%%$'\t'*}"
  endpoint="${row#*$'\t'}"
  url="${endpoint}/1.0"
  state="$STATE_DIR/${name}.fails"
  if curl -fsS --max-time "$TIMEOUT" --cert "$CERT" --key "$KEY" -k -o /dev/null "$url"; then
    rm -f "$state"
    log "OK $name $url"
  else
    fails=0
    if [[ -f "$state" ]]; then
      fails="$(cat "$state" 2>/dev/null || echo 0)"
    fi
    fails=$((fails + 1))
    printf '%s\n' "$fails" >"$state"
    log "FAIL $name $url consecutive=$fails"
    if [[ "$fails" -ge "$FAIL_THRESHOLD" ]]; then
      overall=1
    fi
  fi
done

exit "$overall"
