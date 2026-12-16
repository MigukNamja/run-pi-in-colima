render_broker_modules() {
  local HERDR_BROKER_MODULE
  while IFS= read -r HERDR_BROKER_MODULE; do
    render_template ".sandcastle/$HERDR_BROKER_MODULE" "$SCRIPT_DIR/../herdr/src/$HERDR_BROKER_MODULE" \
      || return 1
  done < <(shipmanifest_rendered_entries | grep -E '^herdr-broker/')
}

render_ladder_modules() {
  local HERDR_LADDER_MODULE
  while IFS= read -r HERDR_LADDER_MODULE; do
    render_template ".sandcastle/$HERDR_LADDER_MODULE" "$SCRIPT_DIR/../herdr/src/$HERDR_LADDER_MODULE" \
      || return 1
  done < <(shipmanifest_rendered_entries | grep -E '^herdr/herdr-ladder-')
}

interactiveslice_render_herdr() {
render_template .sandcastle/herdr/herdr-working.mjs "$SCRIPT_DIR/../herdr/src/herdr/herdr-working.mjs" \
  || die "template render failed: .sandcastle/herdr/herdr-working.mjs (herdr/src/herdr/herdr-working.mjs missing or corrupt?)"
render_broker_modules \
  || die "template render failed: the herdr broker package (one of herdr/src/herdr-broker/*.mjs is missing or corrupt?)"
render_ladder_modules \
  || die "template render failed: the herdr ladder package (one of herdr/src/herdr/herdr-ladder-*.mjs is missing or corrupt?)"
render_template .sandcastle/herdr/herdr-ladder.mjs "$SCRIPT_DIR/../herdr/src/herdr/herdr-ladder.mjs" \
  || die "template render failed: .sandcastle/herdr/herdr-ladder.mjs (herdr/src/herdr/herdr-ladder.mjs missing or corrupt?)"
shipmanifest_write_shared_reexport .sandcastle/herdr/herdr-signalpolicy.mjs herdr/herdr-signalpolicy.mjs \
  || die "re-export render failed: .sandcastle/herdr/herdr-signalpolicy.mjs (shipmanifest_shared_source names no shared source for herdr/herdr-signalpolicy.mjs — restore afk-run/src/signalpolicy.mjs in the installer checkout)"
render_tui_entry
render_vmguard_module
}

render_vmguard_module() {
local VMGUARD_MODULE
while IFS= read -r VMGUARD_MODULE; do
render_template ".sandcastle/$VMGUARD_MODULE" "$SCRIPT_DIR/../vmguard/src/$VMGUARD_MODULE" \
  || die "template render failed: .sandcastle/$VMGUARD_MODULE (vmguard/src/$VMGUARD_MODULE missing or corrupt?)"
done < <(shipmanifest_rendered_entries | grep -E '^vmguard')
}
