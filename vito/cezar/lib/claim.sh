#!/usr/bin/env bash
set -u

. "$(dirname "${BASH_SOURCE[0]}")/runstate.sh"

run_status() {
  local file="$1" id="$2"
  python3 - "$file" "$id" <<'PY'
import json, sys
try:
    runs = json.load(open(sys.argv[1]))
except (OSError, ValueError):
    print("unreadable")
    sys.exit(0)
for r in runs:
    if r.get("id") == sys.argv[2]:
        print(r.get("status", "unknown"))
        sys.exit(0)
print("missing")
PY
}

holder_active() {
  local status
  status="$(run_status "$1" "$2")"
  case "$status" in
    done | cancelled | failed | error | missing) return 1 ;;
    *) HOLDER_STATUS="$status"; return 0 ;;
  esac
}

ticket_key() {
  local repo="${CEZ_GITHUB_REPO:-$(basename "$(dirname "$(state_dir)")")}"
  printf '%s#%s' "$(printf '%s' "$repo" | tr '/ ' '__')" "$1"
}

claim_target() {
  local n="${CEZ_GITHUB_NUMBER:-$(cat tmp/ticket.n 2>/dev/null)}"
  case "$n" in '' | 0 | *[!0-9]*) echo "claim: no valid ticket number"; exit 2 ;; esac
  [ -n "${CEZ_RUN_ID:-}" ] || { echo "claim: CEZ_RUN_ID is unset"; exit 2; }
  printf '%s' "$n"
}

judge_holder() {
  local n="$1" me="$2" runs="$3" holder="$4"
  [ "$holder" = "$me" ] && { echo "claim: #$n already claimed by this run"; exit 0; }
  if [ "$(run_status "$runs" "${holder:-none}")" = unreadable ]; then
    echo "claim: cannot read $runs, so #$n cannot be proven free of run ${holder:-?}; relaunch later"
    exit 1
  fi
  HOLDER_STATUS=""
  if [ -n "$holder" ] && holder_active "$runs" "$holder"; then
    echo "claim: #$n is held by run $holder ($HOLDER_STATUS); this run is a duplicate"
    exit 1
  fi
}

claim() {
  local n me dir lock tries=0
  n="$(claim_target)" || exit $?
  me="${CEZ_RUN_ID:-}"
  dir="$(state_dir)" || { echo "claim: cannot locate the state directory"; exit 2; }
  mkdir -p "$dir/claims" || exit 2
  lock="$dir/claims/$(ticket_key "$n")"
  while [ "$tries" -lt 3 ]; do
    tries=$((tries + 1))
    if mkdir "$lock" 2>/dev/null; then
      printf '%s\n' "$me" > "$lock/run"
      echo "claim: #$n claimed by $me"
      exit 0
    fi
    judge_holder "$n" "$me" "$dir/runs.json" "$(cat "$lock/run" 2>/dev/null)"
    mv "$lock" "$dir/claims/.stale.$$.$tries" 2>/dev/null && rm -rf "$dir/claims/.stale.$$.$tries"
  done
  echo "claim: could not take #$n after $tries tries"
  exit 1
}

case "${1:-}" in
  claim) claim ;;
  *) echo "usage: claim.sh claim"; exit 2 ;;
esac
