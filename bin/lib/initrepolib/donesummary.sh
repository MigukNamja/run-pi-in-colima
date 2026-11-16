print_done_banner() {
  local banner
  banner="$(mktemp "${TMPDIR:-/tmp}/done-summary.XXXXXX")" || die "could not create a temp file for the done summary — check TMPDIR/disk space, then re-run bin/init-repo.sh."
  render_template "$banner" "$SCRIPT_DIR/lib/tpl/done-summary.tpl" \
    "REPO=$REPO" "MODEL_REF=$MODEL_REF" "THINKING=$THINKING" "IMAGE_AFK=$IMAGE_AFK" "NPM_COUNT=${#NPM_EXTENSIONS[@]}" \
    || { rm -f "$banner"; die "done-summary render failed (bin/lib/tpl/done-summary.tpl missing or corrupt?) — re-pull (git pull) and re-run bin/init-repo.sh."; }
  cat "$banner"
  rm -f "$banner"
}
