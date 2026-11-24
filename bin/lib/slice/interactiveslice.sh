
if shopt -u patsub_replacement 2>/dev/null; then :; fi

INTERACTIVESLICE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$INTERACTIVESLICE_DIR/../shipmanifest.sh" || return 1
source "$INTERACTIVESLICE_DIR/../render.sh" || return 1
source "$INTERACTIVESLICE_DIR/../image/pimirror.sh" || return 1
source "$INTERACTIVESLICE_DIR/../secretgate.sh" || return 1
source "$INTERACTIVESLICE_DIR/../seamcontract.sh" || return 1
source "$INTERACTIVESLICE_DIR/../advisorstage.sh" || return 1
source "$INTERACTIVESLICE_DIR/../tuirender.sh" || return 1
source "$INTERACTIVESLICE_DIR/../pipatchrender.sh" || return 1
source "$INTERACTIVESLICE_DIR/interactiveslicelib/stage.sh" || return 1
source "$INTERACTIVESLICE_DIR/interactiveslicelib/provision.sh" || return 1
source "$INTERACTIVESLICE_DIR/interactiveslicelib/renderdocker.sh" || return 1
source "$INTERACTIVESLICE_DIR/interactiveslicelib/renderherdr.sh" || return 1

phase_interactive_scaffold() {
interactiveslice_install_loose
provision_herdr_fork
provision_skill_tool
provision_repo_extensions
interactiveslice_stage_context
advisorstage_promote
interactiveslice_render_dockerfile
interactiveslice_legacy_cleanup
interactiveslice_render_herdr
}
