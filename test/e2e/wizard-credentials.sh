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
