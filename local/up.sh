#!/usr/bin/env bash
# Bring up the Exebox local simulation (mock Incus + dashboard).
# Usage: ./local/up.sh [--with-hub]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "${ROOT}/.." && pwd)"
WITH_HUB=0

for arg in "$@"; do
  case "$arg" in
    --with-hub) WITH_HUB=1 ;;
    -h | --help)
      cat <<'EOF'
Usage: ./local/up.sh [--with-hub]

  (default)   mock Incus workers + dashboard at http://localhost:3000
  --with-hub  also start Pangolin + Gerbil + Traefik (https://app.exebox.local)

Prerequisites: Docker + Docker Compose v2, openssl (for certs).
EOF
      exit 0
      ;;
    *)
      echo "error: unknown argument: $arg (try --help)" >&2
      exit 1
      ;;
  esac
done

cd "$ROOT"

if ! command -v docker >/dev/null 2>&1; then
  echo "error: docker not found on PATH" >&2
  exit 1
fi

if ! docker compose version >/dev/null 2>&1; then
  echo "error: docker compose v2 required" >&2
  exit 1
fi

bash "${ROOT}/gen-certs.sh"

# Pangolin config (gitignored) from example; fill server.secret once.
PANGOLIN_CFG="${ROOT}/pangolin/config/config.yml"
PANGOLIN_EXAMPLE="${ROOT}/pangolin/config/config.yml.example"
if [[ ! -f "$PANGOLIN_CFG" ]]; then
  cp "$PANGOLIN_EXAMPLE" "$PANGOLIN_CFG"
  LOCAL_SECRET="$(openssl rand -hex 32)"
  if [[ "$(uname)" == "Darwin" ]]; then
    sed -i '' "s/REPLACE_ME_LOCAL_SECRET/${LOCAL_SECRET}/" "$PANGOLIN_CFG"
  else
    sed -i "s/REPLACE_ME_LOCAL_SECRET/${LOCAL_SECRET}/" "$PANGOLIN_CFG"
  fi
  echo "wrote ${PANGOLIN_CFG} (local secret)"
elif grep -q 'REPLACE_ME_LOCAL_SECRET' "$PANGOLIN_CFG"; then
  LOCAL_SECRET="$(openssl rand -hex 32)"
  if [[ "$(uname)" == "Darwin" ]]; then
    sed -i '' "s/REPLACE_ME_LOCAL_SECRET/${LOCAL_SECRET}/" "$PANGOLIN_CFG"
  else
    sed -i "s/REPLACE_ME_LOCAL_SECRET/${LOCAL_SECRET}/" "$PANGOLIN_CFG"
  fi
  echo "filled pangolin server.secret"
fi

COMPOSE=(docker compose -f "${ROOT}/docker-compose.yml")

echo "==> building and starting local simulation"
if [[ "$WITH_HUB" -eq 1 ]]; then
  "${COMPOSE[@]}" --profile hub up --build -d
else
  "${COMPOSE[@]}" up --build -d
fi

echo ""
echo "Dashboard (direct):  http://localhost:3000"
echo "Mock Incus ports:    127.0.0.1:18443 (contabo), :18444 (oci-a), :18445 (oci-b)"
echo ""
echo "Host-native Next.js (optional hot reload):"
echo "  cd ${REPO}/web"
echo "  INCUS_WORKERS_FILE=${ROOT}/workers.host.json \\"
echo "  INCUS_CLIENT_CERT=${ROOT}/certs/exebox-web.crt \\"
echo "  INCUS_CLIENT_KEY=${ROOT}/certs/exebox-web.key \\"
echo "  npm run dev"
echo ""
if [[ "$WITH_HUB" -eq 1 ]]; then
  cat <<'EOF'
Hub profile is up. Add to /etc/hosts if missing:
  127.0.0.1 app.exebox.local pangolin.exebox.local api.exebox.local

Then open https://app.exebox.local (self-signed — accept the browser warning).
Pangolin admin UI: https://pangolin.exebox.local (complete first-boot setup if prompted).
Hub profile validates Traefik routing + stack health; use :3000 for daily UI work.
EOF
fi
