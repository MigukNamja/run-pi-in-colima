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

step_zanity() {
  local z pinned have rc
  z="$(find_zanity)" || return 3
  pinned="$(zanity_pinned)"
  have="$("$z" --version 2>/dev/null | sed -n 's/^zanity \([0-9][0-9.]*\).*/\1/p' | head -n 1)"
  if [ -z "$pinned" ] || [ "$have" != "$pinned" ]; then
    printf '   zanity version is %s but vito/cezar/lib/tools.list pins %s; a different zanity can turn the whole backlog new\n' "${have:-unknown}" "${pinned:-nothing}"
    zanity_report_path "$z" "$pinned"
    return 1
  fi
  "$z" check . --baseline .zanity-baseline.json --new-only --fail-on warning
  rc=$?
  if [ "$rc" -ne 0 ]; then
    [ "$rc" -eq 1 ] || printf '   zanity exited %s, which is a failure and never a pass\n' "$rc"
    "$z" check . --baseline .zanity-baseline.json --json 2>/dev/null | node .github/scripts/gateverdict.mjs zanity | sed 's/^/   /'
    return 1
  fi
  local strict=()
  [ "$STRICT" -eq 1 ] && strict=(--strict)
  command -v node >/dev/null 2>&1 || return 3
  node .github/scripts/zanity-ratchet.mjs --base "$BASE" --head "$HEAD_REF" ${strict[@]+"${strict[@]}"}
}
