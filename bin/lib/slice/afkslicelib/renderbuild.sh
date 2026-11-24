afkslice_render_dockerfile() {
  AFK_DF=".sandcastle/Dockerfile.afk"
  render_template "$AFK_DF" "$SCRIPT_DIR/lib/slice/tpl/Dockerfile.afk.tpl" \
    "PI_CLI_PKG=$(pimirror_cli_pkg)" \
    "GHFETCH_PRINTF_ARGS=$(render_printf_args "$SCRIPT_DIR/lib/slice/tpl/ghfetch.sh.tpl")" \
    "GITCRED_PRINTF_ARGS=$(render_printf_args "$SCRIPT_DIR/lib/slice/tpl/gitcred.sh.tpl")" \
    "FRONTEND_BAKE=$(frontend_bake_stage)" $(seam_dockerfile_render_values) \
    || die "template render failed: $AFK_DF (bin/lib/slice/tpl/Dockerfile.afk.tpl missing or corrupt?)"
  pimirror_stamp_append "$AFK_DF" Dockerfile.afk.tpl "$PIMIRROR_TPL_SHA_DOCKERFILE_AFK"
  if git ls-files --error-unmatch "$AFK_DF" >/dev/null 2>&1; then
    git rm --cached --quiet "$AFK_DF"
    info "$AFK_DF untracked (re-rendered from your host pi version every provision/launch) — commit the untracking."
  fi
}

afkslice_parameterize_main() {
  cp "$1/main.mts" ".sandcastle/main.mts"
  AFK_MAIN=".sandcastle/main.mts"
  awk -v model="$MODEL" -v model_ref="$MODEL_REF" -v thinking="$THINKING" -v image="$IMAGE_AFK" -v keys="$PK_REQUIRED_LIST" \
    -v models_rel="$(seam_models_host_rel)" -v advisor_rel="$(seam_advisor_host_rel)" -v stage_dir="$(seam_config_stage)" \
    -f "$SCRIPT_DIR/lib/parameterize.awk" "$AFK_MAIN" > "$AFK_MAIN.new" || { rm -rf "$2" "$AFK_MAIN.new"; die "parameterization pass (spec §4 items 1–6) failed — stock main.mts shape unexpected."; }
  mv "$AFK_MAIN.new" "$AFK_MAIN"
}

afkslice_wire_main() {
  AFK_EXCL_FWD="$(seam_afk_excluded_forwards)"
  AFK_EXCL_JS="[$(printf '%s' "$AFK_EXCL_FWD" | sed 's/[^ ]*/"&"/g; s/ /, /g')]"
  AFK_OUTBOX_REL="$(seam_outbox_host_rel)" AFK_OUTBOX_TARGET="$(seam_outbox_target)"
  AFK_OUTBOX_MKARGS="\"$(printf '%s' "$AFK_OUTBOX_REL" | sed 's|/|", "|g')\""
  afkslice_write_wiring_awk
  awk -v excl_fwd="$AFK_EXCL_FWD" -v excl_js="$AFK_EXCL_JS" \
    -v outbox_rel="$AFK_OUTBOX_REL" -v outbox_target="$AFK_OUTBOX_TARGET" -v lits="$AFK_TMP/mainlits.tsv" \
    -f "$1/wiring.awk" "$AFK_MAIN" > "$AFK_MAIN.new" \
    || { rm -rf "$1" "$AFK_MAIN.new"; die "wiring pass (#260/#189) failed — post-parameterization main.mts shape unexpected. Check the stock template's shape, then re-run bin/init-repo.sh."; }
  mv "$AFK_MAIN.new" "$AFK_MAIN"

  afkslice_strip_comments "$AFK_MAIN"

  node --experimental-strip-types --check "$AFK_MAIN" \
    || { rm -rf "$1"; die "parameterized main.mts does not parse — refusing."; }
}

afkslice_decide_build() {
  render_entrypoint $(seam_entrypoint_render_values)
  HASH_FILE_AFK=".sandcastle/.image-build-hash-afk"
  IMAGE_HASH_AFK="$(image_hash_compute "$AFK_DF" .sandcastle/entrypoint.sh)" \
    || die "AFK image hash compute failed on $AFK_DF + .sandcastle/entrypoint.sh — cannot decide rebuild freshness; re-run bin/init-repo.sh"
  PISTATE_AFK=".sandcastle/.pi-state-afk"
  AFK_INPUTS_CHANGED=0
  [[ -f "$HASH_FILE_AFK" && "$(cat "$HASH_FILE_AFK" 2>/dev/null)" != "$IMAGE_HASH_AFK" ]] && AFK_INPUTS_CHANGED=1
  if [[ "$SKIP_BUILD" -eq 1 ]]; then
    if docker image inspect "$IMAGE_AFK" >/dev/null 2>&1; then
      info "--skip-build: image $IMAGE_AFK exists — skipping build."
      if [[ "$AFK_INPUTS_CHANGED" -eq 1 ]]; then
        warn "Dockerfile.afk/entrypoint.sh changed but --skip-build is set — bin/afk.sh rebuilds before the next AFK run."
      fi
    else
      warn "--skip-build is set and the AFK image $IMAGE_AFK does not exist yet — bin/afk.sh builds it on first launch (build-if-needed), or build now with:
  npx @ai-hero/sandcastle docker build-image --dockerfile .sandcastle/Dockerfile.afk --image-name $IMAGE_AFK"
    fi
  else
    IMAGE_SMOKE=image_smoke_afk image_ensure "$IMAGE_AFK" "$AFK_DF" .sandcastle/entrypoint.sh "$HASH_FILE_AFK" "$PISTATE_AFK" 0
  fi
}
