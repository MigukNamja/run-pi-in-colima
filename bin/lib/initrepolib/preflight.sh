phase_preflight() {
if [[ -d .sandcastle/ssh ]]; then
  info "legacy .sandcastle/ssh/ deploy-key assets found (from an earlier provision) — no longer used or mounted; safe to delete: rm -rf .sandcastle/ssh"
fi

case "$REPO" in
  /Users/*) ;;
  *) warn "$REPO is outside /Users — colima does not share it by default."
     warn "The sandbox bind mount will be EMPTY. Move the repo under /Users (or add a colima mount)." ;;
esac
git -C "$REPO" config user.name >/dev/null 2>&1 || git config --global user.name >/dev/null 2>&1 \
  || warn "No git user.name on host — pi cannot commit inside the sandbox until one exists."
phase_hookwire
}

source "$SCRIPT_DIR/lib/hookwire.sh"
phase_hookwire() {
  hookwire_ensure "$REPO"
}
