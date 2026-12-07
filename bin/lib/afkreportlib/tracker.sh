source "${BASH_SOURCE[0]%/*}/../boundedrun.sh" || return 1

bounded_gh() {
  bounded_run "$1" "$2" "${@:3}"
}

afkreport_gh_state() {
  local n="$1" tmp out
  tmp="$(mktemp "${TMPDIR:-/tmp}/afkreport-gh.XXXXXX")" || return 1
  if bounded_gh "$tmp" "${AFKREPORT_GH_TIMEOUT:-10}" gh issue view "$n" --json state --jq .state; then
    out="$(cat "$tmp" 2>/dev/null)"
    rm -f "$tmp"
    printf '%s' "$out"
    return 0
  fi
  rm -f "$tmp"
  return 1
}

afkreport_tracker_state() {
  local out
  command -v gh >/dev/null 2>&1 || { printf 'tracker unavailable'; return 0; }
  if out="$(afkreport_gh_state "$1")" && [[ -n "$out" ]]; then
    case "$out" in
      CLOSED) printf 'closed' ;;
      OPEN) printf 'still open' ;;
      *) printf 'tracker unavailable' ;;
    esac
    return 0
  fi
  printf 'tracker unavailable'
  return 0
}
