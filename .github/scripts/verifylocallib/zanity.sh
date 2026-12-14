zanity_pinned() {
  sed -n 's/^zanity|binary|\([0-9][0-9.]*\)|.*/\1/p' vito/cezar/lib/tools.list 2>/dev/null | head -n 1
}

zanity_report_path() {
  local z="$1" pinned="$2" dir c v seen=":$1:" rest="$PATH:"
  printf '   ran %s\n' "$z"
  while [ -n "$rest" ]; do
    dir="${rest%%:*}"
    rest="${rest#*:}"
    c="${dir:-.}/zanity"
    [ -f "$c" ] && [ -x "$c" ] || continue
    case "$seen" in *":$c:"*) continue ;; esac
    seen="$seen$c:"
    v="$("$c" --version 2>/dev/null | sed -n 's/^zanity \([0-9][0-9.]*\).*/\1/p' | head -n 1)"
    printf '   also on PATH: %s (%s)\n' "$c" "${v:-unknown}"
    [ -n "$pinned" ] && [ "$v" = "$pinned" ] && printf '   %s has the pin %s and %s shadows it earlier on PATH\n' "$c" "$pinned" "$z"
  done
}

zanity_pin() {
  local z="$1" pinned have
  pinned="$(zanity_pinned)"
  have="$("$z" --version 2>/dev/null | sed -n 's/^zanity \([0-9][0-9.]*\).*/\1/p' | head -n 1)"
  if [ -z "$pinned" ] || [ "$have" != "$pinned" ]; then
    printf '   zanity version is %s but vito/cezar/lib/tools.list pins %s; a different zanity can turn the whole backlog new\n' "${have:-unknown}" "${pinned:-nothing}"
    zanity_report_path "$z" "$pinned"
    return 1
  fi
  return 0
}

zanity_index_snapshot() {
  local dest
  dest="$(mktemp -d "${TMPDIR:-/tmp}/zanity-index-XXXXXX")" || return 1
  if [ ! -d "$dest" ] || ! git checkout-index -a --prefix="$dest/"; then
    rm -rf "$dest"
    return 1
  fi
  printf '%s\n' "$dest"
}

zanity_run() {
  local z="$1" snap="${2:-}" dir rc=0
  dir="${snap:-.}"
  ( cd "$dir" && "$z" check . --baseline .zanity-baseline.json --new-only --fail-on warning ) || rc=$?
  if [ "$rc" -ne 0 ]; then
    [ "$rc" -eq 1 ] || printf '   zanity exited %s, which is a failure and never a pass\n' "$rc"
    ( cd "$dir" && "$z" check . --baseline .zanity-baseline.json --json 2>/dev/null ) |
      node .github/scripts/gateverdict.mjs zanity | sed 's/^/   /'
  fi
  [ -z "$snap" ] || rm -rf "$snap"
  return $rc
}

zanity_ratchet() {
  local args=("$@")
  [ "$STRICT" -eq 1 ] && args+=(--strict)
  command -v node >/dev/null 2>&1 || return 3
  node .github/scripts/zanity-ratchet.mjs "${args[@]}"
}

zanity_worktree() {
  local z="$1" rc=0
  zanity_run "$z" || rc=$?
  if [ "$rc" -ne 0 ]; then
    return 1
  fi
  zanity_ratchet --base "$BASE" --head "$HEAD_REF"
}

zanity_staged() {
  local z="$1" snap rc=0
  snap="$(zanity_index_snapshot)" || {
    printf '   the index could not be snapshotted, so no content is judged\n' >&2
    return 1
  }
  zanity_run "$z" "$snap" || rc=$?
  if [ "$rc" -ne 0 ]; then
    return 1
  fi
  zanity_ratchet --base HEAD --head HEAD --staged
}

step_zanity() {
  local z
  z="$(find_zanity)" || return 3
  zanity_pin "$z" || return 1
  if [ "$STAGED" = 1 ]; then
    zanity_staged "$z"
    return $?
  fi
  zanity_worktree "$z"
}