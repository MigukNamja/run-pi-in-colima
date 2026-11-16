render_tui_entry() {
  local TUI_SIBLING TUI_GUARD_DELETES
  local -a TUI_SIBLINGS=(tui-setup.mts tui-attachgate.mts tui-herdr.mts tui-tailscale.mts tui-launch.mts)  TUI_GUARD_DELETES="$(for GK in $PK_REQUIRED_LIST GH_TOKEN TAILSCALE_AUTHKEY; do printf 'delete process.env.%s;\n' "$GK"; done)"
  info "Writing .sandcastle/tui.mts (model=$MODEL_REF, thinking=$THINKING)…"
  render_template .sandcastle/tui.mts "$SCRIPT_DIR/../tui-run/src/tui.mts.tpl" \
    "MODEL_REF=$MODEL_REF" "THINKING=$THINKING" "IMAGE=$IMAGE" "GUARD_DELETES=$TUI_GUARD_DELETES" \
    $(seam_tui_render_values) \
    || die "template render failed: .sandcastle/tui.mts (tui-run/src/tui.mts.tpl missing or corrupt?)"
  for TUI_SIBLING in "${TUI_SIBLINGS[@]}"; do
    local TUI_SRC="$SCRIPT_DIR/../tui-run/src/$TUI_SIBLING"
    [[ -f "$TUI_SRC.tpl" ]] && TUI_SRC="$TUI_SRC.tpl"
    render_template ".sandcastle/$TUI_SIBLING" "$TUI_SRC" \
      "MODEL_REF=$MODEL_REF" "THINKING=$THINKING" "IMAGE=$IMAGE" "GUARD_DELETES=$TUI_GUARD_DELETES" \
      $(seam_tui_render_values) \
      || die "template render failed: .sandcastle/$TUI_SIBLING (tui-run/src/$TUI_SIBLING or its .tpl missing or corrupt?)"
  done
}
