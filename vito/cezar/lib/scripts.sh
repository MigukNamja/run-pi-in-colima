imports_of() {
  grep -ohE '"\.\.?/[^"]+\.m?js"' "$1" 2>/dev/null | tr -d '"' | sort -u
}

resolve_path() {
  local dir
  dir="$(cd "$(dirname "$1")" 2>/dev/null && pwd -P)" || { printf '%s\n' "$1"; return 0; }
  printf '%s/%s\n' "$dir" "$(basename "$1")"
}

check_file() {
  local rel="${1#"$TARGET"/}"
  if [ ! -f "$1" ]; then
    rep missing script "$rel"
  elif [ "${2:-}" = exec ] && [ ! -x "$1" ]; then
    rep missing script "$rel (not executable)"
  else
    rep ok script "$rel"
  fi
}

SEEN=" "

check_closure() {
  local queue=("$TARGET/$1") cur imp
  while [ "${#queue[@]}" -gt 0 ]; do
    cur="${queue[0]}"; queue=("${queue[@]:1}")
    case "$SEEN" in *" $cur "*) continue ;; esac
    SEEN="$SEEN$cur "
    check_file "$cur"
    [ -f "$cur" ] || continue
    while IFS= read -r imp; do
      [ -n "$imp" ] || continue
      queue+=("$(resolve_path "$(dirname "$cur")/$imp")")
    done < <(imports_of "$cur")
  done
}

check_scripts() {
  local f
  check_file "$TARGET/vito/cezar/cezar-gate.sh" exec
  check_file "$TARGET/vito/cezar/cezar-repair.sh" exec
  check_file "$TARGET/vito/cezar/lib/gate-common.sh"
  check_file "$TARGET/vito/cezar/lib/gate-preflight.sh"
  check_file "$TARGET/vito/cezar/lib/gate-env.sh"
  if [ -d "$TARGET/.github/scripts" ]; then
    rep ok script ".github/scripts/"
  else
    rep missing script ".github/scripts/"
  fi
  for f in verify-local.sh; do check_file "$TARGET/.github/scripts/$f" exec; done
  for f in suite-guard.mjs humanonlygate.mjs; do check_file "$TARGET/.github/scripts/$f"; done
  for f in afk-run/src/freeids.mjs harness/lib/v8tolcov.mjs afk-run/src/diffcov.mjs afk-run/src/afksync/afksync-suitecfg.mjs afk-run/src/afksync/afksync-captureglobs.mjs; do
    check_closure "$f"
  done
}
