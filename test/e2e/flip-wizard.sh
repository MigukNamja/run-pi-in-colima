#!/usr/bin/env bash
set -euo pipefail

if [[ -t 1 ]] && command -v tput >/dev/null 2>&1 && [[ "$(tput colors 2>/dev/null || echo 0)" -ge 8 ]]; then
  BOLD=$(tput bold); DIM=$(tput dim); RESET=$(tput sgr0)
  BLUE=$(tput setaf 4); GREEN=$(tput setaf 2); YELLOW=$(tput setaf 3)
else
  BOLD=""; DIM=""; RESET=""; BLUE=""; GREEN=""; YELLOW=""
fi

STAGE_INDEX=0
TOTAL_STAGES=6
HEAD_PIN="${FLIP_WIZARD_HEAD_PIN:-9a29236b48f9}"
SKIP_DOCKER="${FLIP_WIZARD_SKIP_DOCKER:-0}"
STORE_DIR="${RPI_PROXY_STORE_DIR:-$HOME/.sandcastle-secrets}"
HOST_MODELS="$HOME/.pi/agent/models.json"
ENVF=.sandcastle/.env
MODELSF=.sandcastle/models.json
KEEP_NAMES="GH_TOKEN"

_clear() {
  [[ -t 1 ]] || return 0
  if command -v tput >/dev/null 2>&1 && tput clear 2>/dev/null; then return 0; fi
  printf '\033[2J\033[3J\033[H'
}

banner() {
  _clear
  printf '\n%s%s  %s%s\n' "$BOLD" "$BLUE" "$1" "$RESET"
  printf '%s  %s stages%s\n\n' "$DIM" "$TOTAL_STAGES" "$RESET"
  pause "Ready to start?"
}

stage() {
  _clear
  STAGE_INDEX=$((STAGE_INDEX + 1))
  printf '\n%s%s▸ Stage %s/%s · %s%s\n' "$BOLD" "$BLUE" "$STAGE_INDEX" "$TOTAL_STAGES" "$1" "$RESET"
}

say()  { printf '  %s\n' "$1"; }
step() { printf '  %s•%s %s\n' "$BLUE" "$RESET" "$1"; }
note() { printf '  %s%s%s\n' "$DIM" "$1" "$RESET"; }
warn() { printf '  %s⚠ %s%s\n' "$YELLOW" "$1" "$RESET"; }
good() { printf '  %s✓ %s%s\n' "$GREEN" "$1" "$RESET"; }

pause() {
  printf '  %s%s%s ' "$DIM" "${1:-Press Enter to continue}" "$RESET"
  if ! IFS= read -r _; then note "(no input on stdin — the wizard continues)"; fi
}

confirm() {
  local reply=""
  printf '  %s? %s [y/N] ' "$YELLOW" "$1"
  if ! IFS= read -r reply; then reply=""; fi
  [[ "$reply" =~ ^[Yy] ]]
}

die() {
  warn "$1"
  printf '\n'
  exit 1
}

sha() {
  if command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | cut -d' ' -f1
  else sha256sum "$1" | cut -d' ' -f1; fi
}

fmode() {
  stat -f%Lp "$1" 2>/dev/null || stat -c %a "$1" 2>/dev/null || echo unknown
}

derive_provider_names() {
  node -p 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const k=[];for(const p of Object.values(d.providers||{})){const m=typeof p.apiKey==="string"?p.apiKey.match(/^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/):null;if(m)k.push(m[1])}k.join(" ")' "$1"
}

line_sha() {
  local line
  line="$(grep -E "^${1}=" "$2" 2>/dev/null)" || line=""
  if command -v shasum >/dev/null 2>&1; then printf '%s' "$line" | shasum -a 256 | cut -d' ' -f1
  else printf '%s' "$line" | sha256sum | cut -d' ' -f1; fi
}


source "$(dirname "${BASH_SOURCE[0]}")/wizard-preconditions.sh"
source "$(dirname "${BASH_SOURCE[0]}")/wizard-migrate.sh"
source "$(dirname "${BASH_SOURCE[0]}")/wizard-forwards.sh"
source "$(dirname "${BASH_SOURCE[0]}")/wizard-credentials.sh"
run_wizard() {
  banner "Stage-1 flip: move LLM provider keys into the credential-proxy store"

  stage "Preconditions"
  wizard_preconditions

  stage "Backup (the only copy of the plaintext keys)"
  wizard_backup

  stage "Dry run"
  wizard_dryrun

  stage "Migrate"
  wizard_migrate

  stage "Verify"
  wizard_verify_store
  wizard_source_forwards
  wizard_verify_credentials
  wizard_verify_launch_ready

  stage "Summary + rollback recipe"
  wizard_summary
}

run_wizard "$@"; exit
