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
