#!/usr/bin/env bash
# Recreate Gerbil + Traefik together. Traefik uses network_mode: service:gerbil;
# `docker restart gerbil` alone leaves Traefik on a dead netns (Cloudflare 521).
set -euo pipefail

PANGOLIN_DIR="${PANGOLIN_DIR:-/opt/pangolin}"
PANGOLIN_HEALTH_URL="${PANGOLIN_HEALTH_URL:-https://pangolin.exebox.dev}"
RAW_PORTS="${PANGOLIN_RAW_TCP_PORTS:-9443 9444 9445}"

usage() {
  cat <<'EOF'
Usage: restart-pangolin-stack.sh

  Recreates gerbil and traefik in /opt/pangolin, then waits until:
    - pangolin.exebox.dev responds
    - Gerbil netns is listening on Incus raw TCP ports (9443–9445)

  Never run `docker restart gerbil` by itself.
EOF
}

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  usage
  exit 0
fi

if [[ ! -f "$PANGOLIN_DIR/docker-compose.yml" ]]; then
  echo "error: missing $PANGOLIN_DIR/docker-compose.yml" >&2
  exit 1
fi

cd "$PANGOLIN_DIR"
docker compose up -d --force-recreate --no-deps gerbil
docker compose up -d --force-recreate --no-deps traefik

echo "waiting for $PANGOLIN_HEALTH_URL ..."
ok=0
for _ in $(seq 1 30); do
  if curl -fsS -k --max-time 5 -o /dev/null "$PANGOLIN_HEALTH_URL" 2>/dev/null; then
    ok=1
    break
  fi
  sleep 2
done
if [[ "$ok" -ne 1 ]]; then
  echo "error: $PANGOLIN_HEALTH_URL did not become healthy" >&2
  exit 1
fi

echo "waiting for Incus raw TCP listeners in Gerbil netns ..."
ok=0
for _ in $(seq 1 20); do
  missing=0
  listen="$(docker exec gerbil sh -c 'ss -lnt 2>/dev/null || netstat -lnt 2>/dev/null' || true)"
  for p in $RAW_PORTS; do
    if ! printf '%s\n' "$listen" | grep -Eq ":${p}[[:space:]]"; then
      missing=1
      break
    fi
  done
  if [[ "$missing" -eq 0 ]]; then
    ok=1
    break
  fi
  sleep 2
done
if [[ "$ok" -ne 1 ]]; then
  echo "error: gerbil is not listening on $RAW_PORTS" >&2
  docker exec gerbil sh -c 'ss -lnt 2>/dev/null || netstat -lnt 2>/dev/null' || true
  exit 1
fi

echo "pangolin stack restart ok"
