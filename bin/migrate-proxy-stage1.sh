#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MODELS="$REPO_ROOT/.sandcastle/models.json"
ENVFILE="$REPO_ROOT/.sandcastle/.env"
STORE_DIR="${RPI_PROXY_STORE_DIR:-$HOME/.sandcastle-secrets}"

source "$REPO_ROOT/bin/lib/envcheck.sh" || { echo "error: bin/lib/envcheck.sh missing — run bin/init-repo.sh to provision, then re-run." >&2; exit 1; }

if ! command -v node >/dev/null 2>&1; then
  echo "error: node is required (run this from the host terminal)" >&2
  exit 1
fi
if [[ ! -f "$MODELS" ]]; then
  echo "error: $MODELS not found — run this from a checkout that has been launched once (models.json is generated)" >&2
  exit 1
fi
if [[ ! -f "$ENVFILE" ]]; then
  if env_proxy_store_live; then
    echo "==> $ENVFILE not found, but the credential-proxy store at $STORE_DIR is already live — nothing to migrate; next step: bin/tui.sh"
    exit 0
  fi
  echo "error: $ENVFILE not found and no credential-proxy store exists at $STORE_DIR — nothing to migrate from." >&2
  echo "       A fresh host creates the store without .env: run bin/bootstrap-store.sh (it prompts for the" >&2
  echo "       provider keys and GH_TOKEN and writes the store 0600 outside the repo), then re-run this" >&2
  echo "       script only if .env reappears later." >&2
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

node "$REPO_ROOT/.sandcastle/proxylifecycle/proxylifecycle.mjs" migrate \
  --models "$MODELS" \
  --env "$ENVFILE" \
  --store-dir "$STORE_DIR" \
  $DRY_RUN_FLAG

if [[ -n "$DRY_RUN_FLAG" ]]; then
  echo
  echo "dry-run complete — nothing written. Re-run without --dry-run to perform the migration."
  exit 0
fi

node "$REPO_ROOT/.sandcastle/proxylifecycle/proxylifecycle.mjs" check --store-dir "$STORE_DIR"

if grep -qE '^TAILSCALE_AUTHKEY=' "$STORE_DIR/forwards.env" 2>/dev/null; then
  echo "note: TAILSCALE_AUTHKEY is a retired forward (the sandbox no longer joins the tailnet) — delete the TAILSCALE_AUTHKEY= line from $STORE_DIR/forwards.env, then re-run."
fi

echo
echo "stage 1 migration done. Real keys now live in $STORE_DIR (0600, outside the repo)."
echo "Next launch in this checkout routes LLM traffic through the per-run proxy sidecar."
