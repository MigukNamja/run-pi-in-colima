
if shopt -u patsub_replacement 2>/dev/null; then :; fi

LAUNCHERS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$LAUNCHERS_DIR/render.sh" || return 1
source "$LAUNCHERS_DIR/secretgate.sh" || return 1
source "$LAUNCHERS_DIR/shipmanifest.sh" || return 1
source "$LAUNCHERS_DIR/sentences.sh" || return 1

phase_launchers() {
  info "Writing bin/tui.sh (launcher)…"
  mkdir -p bin
  if [[ -f .sandcastle/pi-tui.sh ]]; then
    rm -f .sandcastle/pi-tui.sh
    info "removed legacy .sandcastle/pi-tui.sh (launcher moved to bin/tui.sh — commit the deletion)"
  fi
  render_template bin/tui.sh "$SCRIPT_DIR/lib/tpl/tui.sh.tpl" \
    "PROVIDER_KEY_NAMES=$PK_REQUIRED_LIST" \
    "${SENTENCE_ARGS[@]}" \
    || die "template render failed: bin/tui.sh (bin/lib/tpl/tui.sh.tpl missing or corrupt?) — re-run bin/init-repo.sh to re-render."
  chmod +x bin/tui.sh

  info "Writing bin/afk.sh (launcher)…"
  if [[ -f .sandcastle/afk.sh ]]; then
    rm -f .sandcastle/afk.sh
    info "removed legacy .sandcastle/afk.sh (launcher moved to bin/afk.sh — commit the deletion)"
  fi
  render_template bin/afk.sh "$SCRIPT_DIR/lib/tpl/afk.sh.tpl" \
    "PROVIDER_KEY_NAMES=$PK_REQUIRED_LIST" \
    "${SENTENCE_ARGS[@]}" \
    || die "template render failed: bin/afk.sh (bin/lib/tpl/afk.sh.tpl missing or corrupt?) — re-run bin/init-repo.sh to re-render."
  chmod +x bin/afk.sh

  # Secret-literal gate over the generated launchers (spec §8): generated
  # runner files must never carry key material — they are re-buildable,
  # committed artifacts. bin/afk.sh was gated at its old render site; the
  # render moved here, and the gate follows it (bin/tui.sh joins — strict
  # coverage growth).
  secret_literal_gate bin/afk.sh bin/tui.sh

  shipmanifest_verify
}
