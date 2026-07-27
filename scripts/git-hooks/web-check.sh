#!/usr/bin/env bash
# Lint + typecheck web/ when web sources are in the file list (or none passed = full).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WEB="$ROOT/web"

if [[ ! -f "$WEB/package.json" ]]; then
  echo "web/package.json missing; skip" >&2
  exit 0
fi

if [[ $# -gt 0 ]]; then
  relevant=0
  for f in "$@"; do
    case "$f" in
      web/*) relevant=1; break ;;
    esac
  done
  if [[ "$relevant" -eq 0 ]]; then
    exit 0
  fi
fi

if [[ ! -d "$WEB/node_modules" ]]; then
  echo "error: web/node_modules missing — run: (cd web && npm ci)" >&2
  exit 1
fi

cd "$WEB"
npm run lint
npm run typecheck
