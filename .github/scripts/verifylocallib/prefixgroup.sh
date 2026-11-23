prefixgroup_whole_tree() {
  [ "$ALL" -eq 1 ] || [ "${#ONLY[@]}" -gt 0 ]
}

prefixgroup_touched_dirs() {
  git diff --name-only "$BASE...$HEAD_REF" 2>/dev/null | grep -E '(^|/)(src|test)/' | sed 's|/[^/]*$||' | sort -u
}

prefixgroup_blocking() {
  local dirs="$1" line key
  while IFS= read -r line; do
    key="${line#new violation: }"
    [ "$key" = "$line" ] && continue
    key="${key%% is not in the baseline*}"
    grep -qxF "${key%/*}" <<<"$dirs" && return 0
  done < "$2"
  return 1
}

step_prefixgroup() {
  command -v python3 >/dev/null 2>&1 || return 3
  local dirs out="$LOG.prefixgroup" rc
  dirs="$(prefixgroup_touched_dirs)"
  if ! prefixgroup_whole_tree && [ -z "$dirs" ]; then
    printf '   no src or test file changed in %s...%s — nothing to group\n' "$BASE" "$HEAD_REF"
    return 0
  fi
  python3 scanners/src/prefixscan.py --check . > "$out" 2>&1
  rc=$?
  [ "$rc" -eq 0 ] && { printf '   prefix groups clean\n'; return 0; }
  if ! prefixgroup_whole_tree && ! prefixgroup_blocking "$dirs" "$out"; then
    printf '   no violation in a folder this diff touches — the whole-tree run (--all or --only prefixgroup) lists the rest\n'
    return 0
  fi
  sed 's/^/   /' "$out"
  return "$rc"
}
