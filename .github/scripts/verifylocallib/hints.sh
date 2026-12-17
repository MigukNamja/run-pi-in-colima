deps_hint() {
  if [ -n "$DEPS_HINT" ]; then
    printf 'install %s\n' "$DEPS_HINT"
  else
    printf '%s\n' "install node (the deps step reads domains.json and runs the manifest's declared installs with it)"
  fi
}

repowise_hint() {
  local lib="$VL_DIR/../../bin/lib/repowisepin.sh"
  if [ -r "$lib" ]; then
    (source "$lib" && repowise_install_hint)
  else
    printf '%s\n' "uv tool install repowise"
  fi
}

hint_repowise() {
  printf '%s\n' "install repowise: $(repowise_hint) (the arm64 parser.h + CPATH recipe is in docs/architecture/gates.md)"
}

hint_zanity() {
  printf '%s\n' "install zanity $(zanity_pinned): the release asset benomahony/zanity v$(zanity_pinned) (zanity-macos-aarch64 on a Mac), checksummed, onto PATH"
}

hint_for() {
  local hint
  hint="$(reg_field "$1" 3)" || hint=""
  case "$hint" in
    @*)
      local emitter="${hint#@}"
      if declare -F "$emitter" >/dev/null 2>&1; then "$emitter"; else printf '%s\n' "the step's tool is missing"; fi
      ;;
    *) printf '%s\n' "$hint" ;;
  esac
}
