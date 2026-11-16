render_broker_modules() {
  local HERDR_BROKER_MODULE
  local -a HERDR_BROKER_MODULES=(
    herdr-broker.mjs
    herdr-broker-auth.mjs
    herdr-broker-connection.mjs
    herdr-broker-context.mjs
    herdr-broker-inspect.mjs
    herdr-broker-listen.mjs
    herdr-broker-pause.mjs
    herdr-broker-report.mjs
    herdr-broker-request.mjs
    herdr-broker-resume.mjs
    herdr-broker-session-meta.mjs
    herdr-broker-upstream.mjs
    herdr-broker-watchdog.mjs
    herdr-broker-wire.mjs
  )
  for HERDR_BROKER_MODULE in "${HERDR_BROKER_MODULES[@]}"; do
    render_template ".sandcastle/$HERDR_BROKER_MODULE" "$SCRIPT_DIR/../herdr/src/$HERDR_BROKER_MODULE" \
      || return 1
  done
}

render_ladder_modules() {
  local HERDR_LADDER_MODULE
  local -a HERDR_LADDER_MODULES=(
    herdr-ladder-channel.mjs
    herdr-ladder-tier.mjs
    herdr-ladder-wire.mjs
  )
  for HERDR_LADDER_MODULE in "${HERDR_LADDER_MODULES[@]}"; do
    render_template ".sandcastle/$HERDR_LADDER_MODULE" "$SCRIPT_DIR/../herdr/src/$HERDR_LADDER_MODULE" \
      || return 1
  done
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
for VMGUARD_MODULE in vmguard.mjs vmguard-docker.mjs; do
render_template ".sandcastle/$VMGUARD_MODULE" "$SCRIPT_DIR/../vmguard/src/$VMGUARD_MODULE" \
  || die "template render failed: .sandcastle/$VMGUARD_MODULE (vmguard/src/$VMGUARD_MODULE missing or corrupt?)"
done
}
