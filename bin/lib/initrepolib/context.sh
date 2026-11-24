phase_context() {
DF=".sandcastle/Dockerfile"
mkdir -p .sandcastle

SC_DI_NEW=0
[[ -f .sandcastle/.dockerignore ]] || SC_DI_NEW=1
ensure_dockerignore .sandcastle/.dockerignore $(dockerignore_entries interactive)
if [[ "$SC_DI_NEW" -eq 1 ]]; then
  info "created .sandcastle/.dockerignore (interactive build context: .sandcastle/) — commit it"
fi

SETUP_DOC=".sandcastle/SETUP_ISSUE_TRACKER.md"
if [[ ! -f "$SETUP_DOC" ]]; then
  render_template "$SETUP_DOC" "$SCRIPT_DIR/lib/slice/tpl/SETUP_ISSUE_TRACKER.md.tpl" \
    || die "template render failed: $SETUP_DOC (bin/lib/slice/tpl/SETUP_ISSUE_TRACKER.md.tpl missing or corrupt?) — re-pull (git pull) and re-run bin/init-repo.sh."
  info "wrote .sandcastle/SETUP_ISSUE_TRACKER.md (custom-tracker variant)"
fi
}
