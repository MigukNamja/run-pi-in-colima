if shopt -u patsub_replacement 2>/dev/null; then :; fi

AFKSLICE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$AFKSLICE_DIR/../render.sh" || return 1
source "$AFKSLICE_DIR/../image/pimirror.sh" || return 1
source "$AFKSLICE_DIR/../image/imagebuild.sh" || return 1
source "$AFKSLICE_DIR/../secretgate.sh" || return 1
source "$AFKSLICE_DIR/../seamcontract.sh" || return 1
source "$AFKSLICE_DIR/../shipmanifest.sh" || return 1
source "$AFKSLICE_DIR/afkslicelib/wiring.sh" || return 1
source "$AFKSLICE_DIR/afkslicelib/shipgate.sh" || return 1
source "$AFKSLICE_DIR/afkslicelib/renderbuild.sh" || return 1
source "$AFKSLICE_DIR/afkslicelib/stageextras.sh" || return 1

phase_afk_slice() {
  local STOCK_SC="$1" AFK_TMP="$2"
  afkslice_render_dockerfile
  afkslice_parameterize_main "$STOCK_SC" "$AFK_TMP"
  afkslice_wire_main "$AFK_TMP"
  afkslice_ship_and_gate
  afkslice_stage_extras "$STOCK_SC" "$AFK_TMP"
  afkslice_add_npm_scripts
  afkslice_ensure_root_dockerignore
  afkslice_decide_build
}
