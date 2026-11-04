#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MODELS="$REPO_ROOT/.sandcastle/models.json"
ENVFILE="$REPO_ROOT/.sandcastle/.env"
STORE_DIR="${RPI_PROXY_STORE_DIR:-$HOME/.sandcastle-secrets}"

if ! command -v node >/dev/null 2>&1; then
  echo "error: node is required (run this from the host terminal)" >&2
  exit 1
fi
if [[ ! -f "$MODELS" ]]; then
  echo "error: $MODELS not found — run this from a checkout that has been launched once (models.json is generated)" >&2
  exit 1
fi
if [[ ! -f "$ENVFILE" ]]; then
  echo "error: $ENVFILE not found — nothing to migrate" >&2
  exit 1
fi
if [[ -f "$ENVFILE" ]] && [[ "$(stat -f '%Lp' "$ENVFILE" 2>/dev/null || stat -c '%a' "$ENVFILE")" != "600" ]]; then
  chmod 600 "$ENVFILE"
  echo "note: fixed $ENVFILE permissions to 0600"
fi

DRY_RUN_FLAG=""
if [[ "${1:-}" == "--dry-run" ]]; then
  DRY_RUN_FLAG="--dry-run"
fi

node "$REPO_ROOT/.sandcastle/proxylifecycle.mjs" migrate \
  --models "$MODELS" \
  --env "$ENVFILE" \
  --store-dir "$STORE_DIR" \
  $DRY_RUN_FLAG

if [[ -n "$DRY_RUN_FLAG" ]]; then
  echo
  echo "dry-run complete — nothing written. Re-run without --dry-run to perform the migration."
  exit 0
fi

node "$REPO_ROOT/.sandcastle/proxylifecycle.mjs" check --store-dir "$STORE_DIR"

echo
echo "stage 1 migration done. Real keys now live in $STORE_DIR (0600, outside the repo)."
echo "Next launch in this checkout routes LLM traffic through the per-run proxy sidecar."
