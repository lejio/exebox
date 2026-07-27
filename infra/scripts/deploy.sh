#!/usr/bin/env bash
# Exebox full deploy: Phase 1 → Pangolin → Newt → Incus → dashboard
# Wraps bootstrap.sh stages in order. After Pangolin, pauses if Integration
# API credentials are missing so you can finish initial setup + paste the key.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# EXEBOX_ROOT lets tests point at a fixture tree (same contract as bootstrap.sh).
ROOT="${EXEBOX_ROOT:-$(cd "$SCRIPT_DIR/../.." && pwd)}"
BOOTSTRAP="$SCRIPT_DIR/bootstrap.sh"
HUB_SECRETS="$ROOT/infra/ansible/inventory/group_vars/hubs/secrets.yml"

YES=0
FROM="site"
TF_ARGS=()

usage() {
  cat <<'EOF'
Usage: deploy.sh [--yes] [--from STAGE] [-- -var 'k=v' ...]

  Runs bootstrap stages in order:
    1. site       terraform apply + ansible site.yml (Phase 1)
    2. pangolin   Pangolin on hubs (Phase 2)
    3. newt       Newt on workers (Phase 2; needs Integration API key)
    4. incus      Incus on workers (Phase 3)
    5. dashboard  ops dashboard on hub (Phase 4)

  --yes           non-interactive; fail if pangolin_api_key / pangolin_org_id
                  are missing after Pangolin (default: prompt and wait)
  --from STAGE    resume from site|pangolin|newt|incus|dashboard
  --              extra args passed to terraform on the site stage only
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    -y|--yes) YES=1; shift ;;
    --from)
      [[ $# -ge 2 ]] || { echo "error: --from needs a stage" >&2; exit 1; }
      FROM="$2"
      shift 2
      ;;
    -h|--help) usage; exit 0 ;;
    --) shift; TF_ARGS+=("$@"); break ;;
    *) TF_ARGS+=("$1"); shift ;;
  esac
done

case "$FROM" in
  site|pangolin|newt|incus|dashboard) ;;
  *)
    echo "error: unknown --from stage '$FROM' (use site|pangolin|newt|incus|dashboard)" >&2
    exit 1
    ;;
esac

if [[ ! -f "$BOOTSTRAP" ]]; then
  echo "error: missing $BOOTSTRAP" >&2
  exit 1
fi

stage_rank() {
  case "$1" in
    site) echo 1 ;;
    pangolin) echo 2 ;;
    newt) echo 3 ;;
    incus) echo 4 ;;
    dashboard) echo 5 ;;
  esac
}

should_run() {
  local stage="$1"
  [[ "$(stage_rank "$stage")" -ge "$(stage_rank "$FROM")" ]]
}

have_api_secrets() {
  [[ -f "$HUB_SECRETS" ]] || return 1
  grep -qE '^[[:space:]]*pangolin_api_key:' "$HUB_SECRETS" || return 1
  grep -qE '^[[:space:]]*pangolin_org_id:' "$HUB_SECRETS" || return 1
}

wait_for_api_secrets() {
  if have_api_secrets; then
    return 0
  fi
  if [[ "$YES" -eq 1 ]]; then
    echo "error: pangolin_api_key / pangolin_org_id missing in $HUB_SECRETS" >&2
    echo "finish Pangolin initial setup, create an Organization API key, then re-run:" >&2
    echo "  ./infra/scripts/deploy.sh --from newt" >&2
    exit 1
  fi
  cat <<EOF

Pangolin is up. Before Newt / Incus / dashboard, add Integration API credentials:

  1. Open https://pangolin.exebox.dev/auth/initial-setup (first time) and create an org
  2. Dashboard → Organization → API Keys → create a key
  3. Set pangolin_api_key and pangolin_org_id in:
       $HUB_SECRETS

Press Enter when secrets.yml is updated (Ctrl-C to abort)...
EOF
  # Read from the controlling TTY when stdin is not a terminal (e.g. piped).
  if [[ -t 0 ]]; then
    read -r _
  elif [[ -r /dev/tty ]]; then
    read -r _ </dev/tty
  else
    echo "error: no TTY to wait on; re-run with --yes after filling secrets, or --from newt" >&2
    exit 1
  fi
  if ! have_api_secrets; then
    echo "error: pangolin_api_key / pangolin_org_id still missing in $HUB_SECRETS" >&2
    exit 1
  fi
}

run_bootstrap() {
  # Propagate EXEBOX_ROOT so fixture-based tests hit the same tree.
  EXEBOX_ROOT="$ROOT" "$BOOTSTRAP" "$@"
}

echo "==> deploy (from=$FROM)"

if should_run site; then
  echo "==> Phase 1: terraform + site.yml"
  if [[ ${#TF_ARGS[@]} -eq 0 ]]; then
    run_bootstrap
  else
    run_bootstrap -- "${TF_ARGS[@]}"
  fi
fi

if should_run pangolin; then
  echo "==> Phase 2: Pangolin (hubs)"
  run_bootstrap --pangolin
fi

if should_run newt || should_run incus || should_run dashboard; then
  wait_for_api_secrets
fi

if should_run newt; then
  echo "==> Phase 2: Newt (workers)"
  run_bootstrap --newt
fi

if should_run incus; then
  echo "==> Phase 3: Incus (workers)"
  run_bootstrap --incus
fi

if should_run dashboard; then
  echo "==> Phase 4: dashboard (hub)"
  run_bootstrap --dashboard
fi

echo "deploy complete"
