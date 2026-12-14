interactiveslice_install_loose() {
EXT_DIR=".sandcastle/.pi/extensions"
mkdir -p "$EXT_DIR"
info "Installing loose extensions into $EXT_DIR (source: ~/.pi/agent/extensions)…"
local item src
for item in ${LOOSE_EXTENSIONS[@]+"${LOOSE_EXTENSIONS[@]}"}; do
  src="$HOME/.pi/agent/extensions/$item"
  if [[ -e "$src" ]]; then
    rm -rf "$EXT_DIR/$item"
    cp -RL "$src" "$EXT_DIR/$item"
  else
    warn "extension '$item' not found in ~/.pi/agent/extensions — skipped"
  fi
done
find "$EXT_DIR" -name .DS_Store -delete 2>/dev/null \
  || warn "some .DS_Store entries under $EXT_DIR could not be deleted — the image build carries them"

local DANGLING
DANGLING="$(find "$EXT_DIR" -type l 2>/dev/null)"
[[ -z "$DANGLING" ]] || die "loose extensions contain symlink(s) that cannot survive the image build:
$DANGLING
  They must be real files inside $EXT_DIR (cp -L copies content, not links).
  Re-run after removing the link from ~/.pi/agent/extensions/."
}

interactiveslice_stage_context() {
PI_CFG_DIR=".sandcastle/.pi/agent"
mkdir -p "$PI_CFG_DIR"
info "Copying pi context files into $PI_CFG_DIR (source: ~/.pi/agent)…"
local item src
for item in ${PI_CONFIG_FILES[@]+"${PI_CONFIG_FILES[@]}"}; do
  src="$HOME/.pi/agent/$item"
  if [[ -f "$src" ]]; then
    cp -f "$src" "$PI_CFG_DIR/$item"
    if secret_literal_in "$PI_CFG_DIR/$item"; then
      warn "$item looks like it contains a literal API key — check it before building the image!"
    fi
  else
    warn "pi context file '$item' not found in ~/.pi/agent — skipped"
  fi
done
}
