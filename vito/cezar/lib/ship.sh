#!/usr/bin/env bash
set -u
base="${CEZ_BASE:-main}"
base="${base#origin/}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SCRIPT_DIR/shipbase.sh"
. "$SCRIPT_DIR/shippush.sh"

ticket_number() {
  local n="${CEZ_GITHUB_NUMBER:-}"
  [ -n "$n" ] || n="$(cat tmp/ticket.n 2>/dev/null)"
  case "$n" in '' | 0 | *[!0-9]*) echo "ship: no valid ticket number"; exit 2 ;; esac
  printf '%s' "$n"
}

where_found() {
  local n="$1" prs
  git fetch origin --quiet 2>/dev/null || { echo "ship: fetch failed, cannot tell whether #$n is on origin/$base" >&2; return 2; }
  if git log "refs/remotes/origin/$base" --format=%s 2>/dev/null | grep -q "^#$n: "; then
    echo "merged into origin/$base"
    return 0
  fi
  prs="$(gh pr list --state open --limit 1000 --base "$base" --json number,title \
    --jq ".[] | select(.title | startswith(\"#$n: \")) | \"in open PR #\\(.number) against $base\"")" \
    || { echo "ship: gh pr list failed" >&2; return 2; }
  printf '%s\n' "$prs" | head -n 1 | grep .
}

done_check() {
  local n found
  n="$(ticket_number)" || exit 2
  found="$(where_found "$n")"
  case $? in
    0) echo "ship: ticket #$n already done, $found; nothing to do"; exit 0 ;;
    2) exit 2 ;;
  esac
  echo "not done: no merge into origin/$base and no open PR against $base for #$n"
  exit 1
}

no_change() {
  local b proof
  b="$(cat tmp/fork.sha)"
  [ "$(git rev-list --count "$b"..HEAD)" = 0 ] && [ -z "$(git status --porcelain --untracked-files=no)" ] \
    || { echo "ship: the tree differs from the fork point, not a no-change run"; exit 1; }
  proof="$(sed -n 's/^commit \([0-9a-f]\{7,40\}\)$/\1/p' tmp/nochange.proof 2>/dev/null | head -n 1)"
  [ -n "$proof" ] || { echo "ship: no tmp/nochange.proof line 'commit <sha>', a no-change run must cite the commit that satisfies the ticket"; exit 1; }
  git fetch origin --quiet 2>/dev/null || { echo "ship: fetch failed, cannot verify the proof commit"; exit 1; }
  git merge-base --is-ancestor "$proof" "refs/remotes/origin/$base" 2>/dev/null \
    || { echo "ship: proof commit $proof is not on origin/$base, not a no-change run"; exit 1; }
  echo "ship: no change required, satisfied by $proof on origin/$base"
}

nothing_left() {
  local found
  found="$(where_found "$1")" || { echo "ship: the rebase left nothing to publish and #$1 is on no origin/$base commit or open PR"; return 1; }
  echo "ship: the rebase left nothing to publish, #$1 is already done: $found"
}

base_check() {
  remote_has_base
  case $? in
    0) echo "ship: the base branch $base is on origin" ;;
    2) base_unreachable; exit 1 ;;
    *) echo "ship: not on origin: the base branch $base, $(base_ways_out)"; exit 1 ;;
  esac
}

case "${1:-}" in
  done-check) done_check ;;
  no-change) no_change ;;
  base-check) base_check ;;
  forkpoint) forkpoint ;;
  publish) publish ;;
  sync-base) SYNC_KEEP=1 sync_base; exit $? ;;
  push-repairable) push_repairable ;;
  push-environment) push_environment ;;
  *) echo "usage: ship.sh done-check|no-change|base-check|forkpoint|publish|sync-base|push-repairable|push-environment"; exit 2 ;;
esac