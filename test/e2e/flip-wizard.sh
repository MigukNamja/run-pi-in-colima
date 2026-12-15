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


wizard_preconditions_tools() {
  command -v git >/dev/null 2>&1 || die "git not found."
  command -v node >/dev/null 2>&1 || die "node not found — the flip runs the migration tooling through node."
  command -v jq >/dev/null 2>&1 || die "jq not found — the migration tooling needs it."
  [[ -f bin/migrate-proxy-stage1.sh ]] || die "bin/migrate-proxy-stage1.sh not found — run the wizard from the repo root of the flipped checkout."
}

wizard_preconditions_tracked_state() {
  [[ -f "$ENVF" ]] || die "$ENVF missing — this checkout was never provisioned; run bin/init-repo.sh first (not part of the flip)."
  [[ -f "$MODELSF" ]] || die "$MODELSF missing — provision first (bin/init-repo.sh)."
  git ls-files --error-unmatch "$ENVF" >/dev/null 2>&1 && die "$ENVF is TRACKED — it must be gitignored before the flip; fix the tree, then re-run."
  git ls-files --error-unmatch "$MODELSF" >/dev/null 2>&1 && die "$MODELSF is TRACKED — the flip rewrites it and a tracked rewrite dirties the host main tree. Run bin/init-repo.sh (it untracks it), commit the untracking, then re-run."
  good ".env + models.json are untracked (the flip leaves the tree clean)"
}

wizard_preconditions_host_agreement() {
  [[ -f "$HOST_MODELS" ]] || die "host pi config $HOST_MODELS missing — the flip cross-checks the staged models.json against it."
  HOST_NAMES="$(derive_provider_names "$HOST_MODELS")" || die "could not parse $HOST_MODELS — fix the host pi config first."
  [[ -n "$HOST_NAMES" ]] || die "no provider key references found in $HOST_MODELS — nothing to migrate; if that is wrong, fix the host config first."
  if [[ -f "$STORE_DIR/providers.json" ]]; then
    still=""
    for k in $HOST_NAMES; do grep -qE "^${k}=" "$ENVF" 2>/dev/null && still="$still $k"; done
    if [[ -z "${still// /}" ]]; then
      die "already migrated: a store exists at $STORE_DIR and .env declares none of $HOST_NAMES — this checkout is on stage 1. Nothing to do; inspect the store (ls -la $STORE_DIR) instead of re-migrating."
    fi
    die "a store already exists at $STORE_DIR but .env still declares:$still — partial migration state. Reconcile by hand (compare .env with the store's provider-keys.env), or move the store aside (mv $STORE_DIR ${STORE_DIR}.stale) and re-run."
  fi
  good "no pre-existing store at $STORE_DIR"
}

wizard_preconditions_provider_agreement() {
  PROVIDER_NAMES="$(derive_provider_names "$MODELSF")" || die "could not parse $MODELSF — re-provision (bin/init-repo.sh) before flipping."
  [[ -n "$PROVIDER_NAMES" ]] || die "$MODELSF declares no provider key references — nothing to migrate; if that is wrong, re-provision first."
  [[ "$PROVIDER_NAMES" == "$HOST_NAMES" ]] || die "provider key names drifted between $HOST_MODELS ($HOST_NAMES) and $MODELSF ($PROVIDER_NAMES) — re-run bin/init-repo.sh to re-stage, then flip."
  good "provider key names (host config agrees with the staged models.json): $PROVIDER_NAMES"
}

wizard_preconditions() {
  say "This wizard migrates THIS checkout to the credential-proxy stage 1: the provider"
  say "keys leave $ENVF and move to the store at $STORE_DIR"
  say "(0600, outside the repo). models.json is rewritten to proxy shape."
  say "It refuses rather than guesses on any unexpected state."
  note ""
  wizard_preconditions_tools
  git merge-base --is-ancestor "$HEAD_PIN" HEAD 2>/dev/null \
    || die "HEAD does not contain $HEAD_PIN — merge PR #339 to main, git pull, re-run. (Override for rehearsals: FLIP_WIZARD_HEAD_PIN.)"
  good "HEAD contains $HEAD_PIN"
  [[ -z "$(git status --porcelain --untracked-files=no)" ]] \
    || die "tracked tree is dirty — an AFK run's end-of-run sync merges into this tree and git refuses a dirty one. Commit or stash (git stash push -m \"flip-334 pre-backup\"), then re-run."
  good "tracked tree clean"
  wizard_preconditions_tracked_state
  wizard_preconditions_host_agreement
  wizard_preconditions_provider_agreement
  if [[ "$SKIP_DOCKER" != "1" ]]; then
    command -v docker >/dev/null 2>&1 || die "docker CLI not found — is colima installed? (brew install colima docker && colima start)"
    docker info >/dev/null 2>&1 || die "docker daemon unreachable — colima start, then re-run."
    RUNNING="$(docker ps --format '{{.Names}}' 2>/dev/null | grep -i sandcastle)" || RUNNING=""
    [[ -z "$RUNNING" ]] || die "a sandcastle container is running ($RUNNING) — the flip rewrites .env under any live launch. Wait for it to finish (or stop it), then re-run."
    good "docker up, no sandcastle containers running"
  else
    warn "FLIP_WIZARD_SKIP_DOCKER=1 — docker checks skipped (rehearsal mode; the preflight stage will not run)"
  fi
  pause "Preconditions met. Continue to backup?"
}

wizard_backup() {
  BACKUP_DIR="$HOME/.sandcastle-backups/$(date +%Y%m%d-%H%M%S)"
  mkdir -m 0700 -p "$BACKUP_DIR"
  cp -p "$ENVF" "$BACKUP_DIR/env"
  cp -p "$MODELSF" "$BACKUP_DIR/models.json"
  cp -p "$HOST_MODELS" "$BACKUP_DIR/host-models.json"
  chmod 0600 "$BACKUP_DIR/env" "$BACKUP_DIR/models.json" "$BACKUP_DIR/host-models.json"
  for pair in "$ENVF:env" "$MODELSF:models.json" "$HOST_MODELS:host-models.json"; do
    src="${pair%%:*}"; dst="${pair##*:}"
    [[ "$(sha "$src")" == "$(sha "$BACKUP_DIR/$dst")" ]] || die "backup verification failed for $dst — aborting before anything changed."
  done
  good "backup verified byte-identical: $BACKUP_DIR (0700)"
  note "env        $(sha "$ENVF")"
  note "models     $(sha "$MODELSF")"
  note "host-model $(sha "$HOST_MODELS")"
  note "Never move this directory into iCloud-synced paths (Desktop/Documents)."
  PRE_KEEP=""
  for k in $KEEP_NAMES; do grep -qE "^${k}=" "$ENVF" && PRE_KEEP="$PRE_KEEP $k"; done
  note "non-provider credentials that must survive the migrate: $PRE_KEEP"
  pause "Backup safe. Continue to the dry run?"
}

wizard_dryrun() {
  say "bin/migrate-proxy-stage1.sh --dry-run prints the plan without touching"
  say "anything: which key lines move to the store, what models.json becomes."
  bin/migrate-proxy-stage1.sh --dry-run || die "dry run failed — nothing was changed; paste the output back."
  say ""
  confirm "Run the real migration now? (writes the store, rewrites .env + models.json)" || die "stopped at the gate — nothing was changed; the backup remains at $BACKUP_DIR"
}

wizard_migrate() {
  if ! bin/migrate-proxy-stage1.sh; then
    warn "THE MIGRATION FAILED MIDWAY — finish by hand, in this order:"
    say "  1. mv $STORE_DIR ${STORE_DIR}.failed  (set the half-built store aside)"
    say "  2. cp -p $BACKUP_DIR/env $ENVF && cp -p $BACKUP_DIR/models.json $MODELSF"
    say "  3. re-run this wizard (it starts over from the restored state)"
    say "State right now: store at $STORE_DIR (may be partial), .env/models.json as the migrate left them."
    die "stopping here — paste the migrate output back before touching anything else."
  fi
  good "migration completed"
}

wizard_verify_store() {
  node .sandcastle/proxylifecycle/proxylifecycle.mjs check --store-dir "$STORE_DIR" || die "store check failed after migration — paste the output back."
  good "store check OK ($STORE_DIR)"
  [[ "$(fmode "$STORE_DIR")" == "700" ]] || die "store dir is not 0700 (got $(fmode "$STORE_DIR")) — the migrate tool is expected to set it; paste the store listing back."
  [[ "$(fmode "$STORE_DIR/provider-keys.env")" == "600" ]] || die "provider-keys.env is not 0600 (got $(fmode "$STORE_DIR/provider-keys.env")) — real keys would be host-readable; chmod 600 it, then paste the store listing back."
  good "store permissions hold (dir 0700, key file 0600)"
}

forwards_conflicts() {
  for k in $valued; do
    fwd_val="$(env_declared_value "$FORWARDS" "$k" 2>/dev/null)" || fwd_val=""
    if [[ -n "$fwd_val" ]]; then
      env_val="$(env_declared_value "$ENVF" "$k")"
      [[ "$fwd_val" == "$env_val" ]] || warn "$FORWARDS already supplies $k with a different value — the store copy is authoritative; .env's old value stays in the backup."
    else
      ext_names="$ext_names $k"
    fi
  done
}

forwards_stage_fresh_copy() {
  if [[ -f "$FORWARDS" ]]; then
    ( umask 077; sed $sed_exprs "$FORWARDS" > "$FORWARDS.fwtmp" ) || die "could not stage $FORWARDS.fwtmp from the existing forwards.env — check the store directory permissions, then paste the output back."
    fw_mode="$(fmode "$FORWARDS")"
    [[ "$fw_mode" == "600" ]] || note "forwards.env exists but is not 0600 (got $fw_mode) — chmod 600 $FORWARDS before relying on it (the launcher refuses it otherwise)."
  else
    ( umask 077; : > "$FORWARDS.fwtmp" ) || die "could not stage $FORWARDS.fwtmp — check the store directory permissions, then paste the output back."
  fi
}

forwards_append_missing() {
  appended=""
  for k in $ext_names; do
    k_val="$(env_declared_value "$ENVF" "$k")"
    ( umask 077; printf '%s=%s\n' "$k" "$k_val" >> "$FORWARDS.fwtmp" ) || die "could not append $k to $FORWARDS.fwtmp — check the store directory permissions, then paste the output back."
    appended="$appended $k"
  done
}

wizard_forwards_extend() {
  ext_names=""
  forwards_conflicts
  [[ -n "$ext_names" ]] || return 0
  sed_exprs=""
  for k in $ext_names; do sed_exprs="$sed_exprs -e /^${k}=/d"; done
  forwards_stage_fresh_copy
  forwards_append_missing
  mv "$FORWARDS.fwtmp" "$FORWARDS"
  chmod 600 "$FORWARDS"
  good "wrote the missing forward(s) into $FORWARDS (0600):$appended"
}

wizard_forwards_supply_notes() {
  if [[ -f "$FORWARDS" ]]; then
    fw_mode="$(fmode "$FORWARDS")"
    [[ "$fw_mode" == "600" ]] || note "forwards.env is not 0600 (got $fw_mode) — chmod 600 $FORWARDS before relying on it (the launcher refuses it otherwise)."
    for k in $KEEP_NAMES; do
      grep -Eq "^${k}=.+" "$FORWARDS" 2>/dev/null || note "forwards.env carries no non-empty ${k} — add ${k}=value to it (0600), or the launch will refuse."
    done
  fi
}

wizard_source_forwards() {
  FORWARDS="$STORE_DIR/forwards.env"
  trap 'rm -f "$FORWARDS.fwtmp"' EXIT
  source bin/lib/envcheck.sh
  VOCAB="$(env_forwardable_names .sandcastle/forwards.mjs)" \
    || die "cannot read the forwardable vocabulary from .sandcastle/forwards.mjs — the de-key move only touches names the vocabulary sanctions; re-provision (bin/init-repo.sh), then paste the output back. Evidence: the extractor's own error is printed above."
  good "forwardable vocabulary: $VOCAB"
  valued=""
  for k in $VOCAB; do
    if ! k_val="$(env_declared_value "$ENVF" "$k" 2>/dev/null)"; then k_val=""; fi
    [[ -z "$k_val" ]] || valued="$valued $k"
  done
  if [[ -z "$valued" ]] && [[ ! -f "$FORWARDS" ]]; then
    die "no valued GH_TOKEN in $ENVF to source the forwards from — paste the value(s) directly into $FORWARDS as NAME=value (0600), then run bin/tui.sh --preflight to verify. Evidence: $ENVF declares no valued line from: $VOCAB."
  fi
  wizard_forwards_extend
  wizard_forwards_supply_notes
}

wizard_credentials_keep_intact() {
  for k in $PRE_KEEP; do
    grep -qE "^${k}=" "$ENVF" || die "$k vanished from .env — stages 2/3 credentials must stay. Restore: cp -p $BACKUP_DIR/env $ENVF, then paste the migrate output back."
    [[ "$(line_sha "$k" "$ENVF")" == "$(line_sha "$k" "$BACKUP_DIR/env")" ]] || die "$k changed in .env — the migrate must only move provider keys. Restore: cp -p $BACKUP_DIR/env $ENVF, then paste the migrate output back."
  done
  good "non-provider credentials byte-identical in .env:$PRE_KEEP"
}

wizard_credentials_env_clean() {
  for k in $PROVIDER_NAMES; do
    grep -qE "^${k}=" "$ENVF" && die "$k is still declared in .env after the migrate — unexpected; paste the migrate output back."
  done
  good ".env no longer declares any provider key"
  [[ "$(sha "$HOST_MODELS")" == "$(sha "$BACKUP_DIR/host-models.json")" ]] || die "host $HOST_MODELS changed during the migrate — it must be read-only input. Restore: cp -p $BACKUP_DIR/host-models.json $HOST_MODELS, then paste the migrate output back."
  good "host $HOST_MODELS untouched (read-only input, as designed)"
}

wizard_store_keys_present() {
  for k in $PROVIDER_NAMES; do
    grep -qE "^${k}=." "$STORE_DIR/provider-keys.env" || die "store is missing $k (or its value is empty) in provider-keys.env — paste the store listing back (never the values)."
  done
  good "store holds every derived provider key: $PROVIDER_NAMES"
}

wizard_dekey_env_line() {
  k="$1"
  tmpf="$ENVF.stage2move"
  ( umask 077; sed "s/^[[:space:]]*${k}=.*/${k}=/" "$ENVF" > "$tmpf" && mv "$tmpf" "$ENVF" ) || die "could not rewrite $ENVF for the $k move — paste the output back."
  chmod 600 "$ENVF"
}

wizard_shadow_warnings() {
  for k in $shadowed; do
    warn "$k still carries a value in .env but $FORWARDS does not supply it — the launcher's valued-line gate refuses this state at launch; add ${k}=value to $FORWARDS (0600) or delete the line from .env, then run bin/tui.sh --preflight."
  done
}

wizard_verify_credentials() {
  wizard_store_keys_present
  wizard_credentials_keep_intact
  dekeyed=""
  shadowed=""
  for k in $VOCAB; do
    k_val="$(env_declared_value "$ENVF" "$k" 2>/dev/null)" || k_val=""
    [[ -z "$k_val" ]] && continue
    fwd_supplied="$(env_declared_value "$FORWARDS" "$k" 2>/dev/null)" || fwd_supplied=""
    [[ -n "$fwd_supplied" ]] || { shadowed="$shadowed $k"; continue; }
    wizard_dekey_env_line "$k"
    dekeyed="$dekeyed $k"
  done
  [[ -z "$dekeyed" ]] || good "moved$dekeyed value(s) out of .env — the manifest is names-only; $FORWARDS is the one source (stage 2, #337)"
  wizard_shadow_warnings
  wizard_credentials_env_clean
}

wizard_verify_launch_ready() {
  if [[ "$SKIP_DOCKER" != "1" ]]; then
    (
      source bin/lib/launcherlib.sh
      launcher_preflight $PROVIDER_NAMES
    ) || die "the launcher preflight refused in proxy mode — paste its ERROR lines back (the flip must end launch-ready)."
    good "launcher preflight passes in proxy mode (the launch gate agrees with the install state)"
  fi
  [[ -z "$(git status --porcelain --untracked-files=no)" ]] || die "the flip dirtied the tracked tree — unexpected (both files are untracked). Run git status --porcelain -uno and paste it back."
  good "tracked tree still clean (host-tree hygiene holds)"
}

wizard_summary() {
  say "FLIPPED: this checkout now routes LLM traffic through the per-run proxy"
  say "sidecar. Provider values and the forwarded credentials live"
  say "only in the store — .env is a names-only manifest (stage 2, #337)."
  say ""
  note "store      $STORE_DIR (0600 files, outside the repo)"
  note "backup     $BACKUP_DIR (0700 dir, 0600 files — the rollback anchor; keep it until the flip is verified)"
  note "env hash   $(sha "$ENVF")"
  note "models     $(sha "$MODELSF")"
  note ""
  say "First launch after the flip rebuilds both sandbox images (the #334"
  say "sweep changed the baked entrypoint; expect minutes, once)."
  say ""
  say "ROLLBACK (prints the exact commands; run them only if you must):"
  say "  mv $STORE_DIR ${STORE_DIR}.rollback-\$(date +%Y%m%d-%H%M%S)"
  say "  cp -p $BACKUP_DIR/env $ENVF"
  say "  cp -p $BACKUP_DIR/models.json $MODELSF"
  say "  then re-run the launcher preflight (bin/tui.sh --preflight)."
  say "  Moving the store aside is what returns the launcher to the legacy"
  say "  path — restoring the files alone would leave proxy routing with the"
  say "  old plaintext keys back in .env."
  say ""
  say "Record the flip on ticket #334:"
  say "  gh issue comment 334 --body \"flipped at $(git rev-parse --short HEAD); store ok; preflight ok\""
  printf '\n'
}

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
