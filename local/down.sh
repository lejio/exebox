#!/usr/bin/env bash
# Tear down the Exebox local simulation.
# Usage: ./local/down.sh [--volumes]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VOLUMES=0

for arg in "$@"; do
  case "$arg" in
    --volumes | -v) VOLUMES=1 ;;
    -h | --help)
      echo "Usage: ./local/down.sh [--volumes]"
      exit 0
      ;;
  esac
done

cd "$ROOT"
ARGS=(down --remove-orphans)
if [[ "$VOLUMES" -eq 1 ]]; then
  ARGS+=(--volumes)
fi

# Include hub profile so hub containers are also removed when present.
docker compose --profile hub "${ARGS[@]}"
echo "local simulation stopped"
