bashcov_select_bash() {
  local cand ver major minor
  for cand in "$@"; do
    [[ -n "$cand" && -x "$cand" ]] || continue
    ver="$("$cand" -c 'printf %s.%s "${BASH_VERSINFO[0]:-0}" "${BASH_VERSINFO[1]:-0}"' 2>/dev/null)" || continue
    major="${ver%%.*}"
    minor="${ver#*.}"
    [[ "$major" =~ ^[0-9]+$ && "$minor" =~ ^[0-9]+$ ]] || continue
    if [[ "$major" -gt 4 ]] || { [[ "$major" -eq 4 ]] && [[ "$minor" -ge 2 ]]; }; then
      printf '%s\n' "$cand"
      return 0
    fi
  done
  return 1
}

bashcov_first_bash() {
  local cand
  for cand in "$@"; do
    if [[ -n "$cand" && -x "$cand" ]]; then
      printf '%s\n' "$cand"
      return 0
    fi
  done
  return 1
}
