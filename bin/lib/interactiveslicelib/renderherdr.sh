render_broker_modules() {
  local HERDR_BROKER_MODULE
  while IFS= read -r HERDR_BROKER_MODULE; do
    render_template ".sandcastle/$HERDR_BROKER_MODULE" "$SCRIPT_DIR/../herdr/src/$HERDR_BROKER_MODULE" \
      || return 1
  done < <(shipmanifest_rendered_entries | grep -E '^herdr-broker')
}

render_ladder_modules() {
  local HERDR_LADDER_MODULE
  while IFS= read -r HERDR_LADDER_MODULE; do
    render_template ".sandcastle/$HERDR_LADDER_MODULE" "$SCRIPT_DIR/../herdr/src/$HERDR_LADDER_MODULE" \
      || return 1
  done < <(shipmanifest_rendered_entries | grep -E '^herdr-ladder-')
}

interactiveslice_render_herdr() {
render_template .sandcastle/herdr-working.mjs "$SCRIPT_DIR/../herdr/src/herdr-working.mjs" \
  || die "template render failed: .sandcastle/herdr-working.mjs (herdr/src/herdr-working.mjs missing or corrupt?)"
render_broker_modules \
  || die "template render failed: the herdr broker package (one of herdr/src/herdr-broker*.mjs is missing or corrupt?)"
render_ladder_modules \
  || die "template render failed: the herdr ladder package (one of herdr/src/herdr-ladder-*.mjs is missing or corrupt?)"
render_template .sandcastle/herdr-ladder.mjs "$SCRIPT_DIR/../herdr/src/herdr-ladder.mjs" \
  || die "template render failed: .sandcastle/herdr-ladder.mjs (herdr/src/herdr-ladder.mjs missing or corrupt?)"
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
