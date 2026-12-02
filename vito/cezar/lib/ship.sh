#!/usr/bin/env bash
set -u
base="${CEZ_BASE:-main}"
base="${base#origin/}"

ticket_number() {
  local n="${CEZ_GITHUB_NUMBER:-}"
  [ -n "$n" ] || n="$(cat tmp/ticket.n 2>/dev/null)"
  case "$n" in '' | 0 | *[!0-9]*) echo "ship: no valid ticket number"; exit 2 ;; esac
  printf '%s' "$n"
}

where_found() {
  local n="$1" cur ref
  cur="$(git rev-parse --abbrev-ref HEAD)"
  git fetch origin --quiet 2>/dev/null || echo "ship: fetch failed, remote checks may be stale"
  while read -r ref; do
    case "$ref" in
      "refs/heads/$cur" | "refs/remotes/origin/$cur" | refs/remotes/origin/HEAD) continue ;;
    esac
    git log "$ref" --format=%s 2>/dev/null | grep -q "^#$n: " || continue
    case "$ref" in
      "refs/heads/$base") echo "in local $base" ;;
      "refs/remotes/origin/$base") echo "in remote $base" ;;
      refs/heads/*) echo "in local branch ${ref#refs/heads/}" ;;
      *) echo "in remote branch ${ref#refs/remotes/}" ;;
    esac
    return 0
  done < <(git for-each-ref --format='%(refname)' refs/heads refs/remotes)
  gh pr list --state open --limit 200 --json number,title,headRefName \
    --jq ".[] | select((.title | startswith(\"#$n: \")) or (.headRefName | test(\"(^|[/-])$n([/-]|\$)\"))) | \"in open PR #\\(.number)\"" 2>/dev/null | head -n 1 | grep .
}

done_check() {
  local n found
  n="$(ticket_number)" || exit 2
  if found="$(where_found "$n")" && [ -n "$found" ]; then
    echo "ship: ticket #$n already done, $found; nothing to do"
    exit 0
  fi
  echo "ship: ticket #$n not found in any branch, base or open PR"
  exit 1
}

no_change() {
  local b
  b="$(cat tmp/fork.sha)"
  [ "$(git rev-list --count "$b"..HEAD)" = 0 ] && [ -z "$(git status --porcelain --untracked-files=no)" ] \
    || { echo "ship: the tree differs from the fork point, not a no-change run"; exit 1; }
  echo "ship: no change required"
}

push_class() {
  local out="$1"
  if grep -q 'pre-push: push blocked' "$out"; then echo hook
  elif grep -qiE 'Authentication failed|could not read Username|returned error: 40[0-9]|Permission to .* denied|protected branch|hook declined' "$out"; then echo auth
  elif grep -qE 'stale info|fetch first|non-fast-forward|\[rejected\]' "$out"; then echo lease
  elif grep -qiE 'Could not resolve host|unable to access|Connection (timed out|reset|refused)|early EOF|RPC failed|returned error: 5[0-9][0-9]|Operation timed out' "$out"; then echo transport
  else echo unknown
  fi
}

already_pushed() {
  [ "$(git ls-remote origin "refs/heads/$1" 2>/dev/null | cut -f1)" = "$(git rev-parse HEAD)" ]
}

push_branch() {
  local branch="$1" out=tmp/push-out.txt attempt class
  mkdir -p tmp
  for attempt in 1 2 3; do
    git push -u --force-with-lease="refs/heads/$branch" origin "HEAD:refs/heads/$branch" > "$out" 2>&1 && return 0
    already_pushed "$branch" && return 0
    class="$(push_class "$out")"
    echo "$class" > tmp/push.class
    [ "$class" = transport ] || break
    echo "ship: push attempt $attempt failed on transport, retrying"
    sleep $((attempt * ${SHIP_PUSH_BACKOFF:-5}))
  done
  tail -n 60 "$out"
  case "$class" in
    hook) echo "ship: push refused by the pre-push gates"; exit 3 ;;
    lease) echo "ship: push rejected, another writer changed $branch; not overwriting"; exit 4 ;;
    auth) echo "ship: push refused by the remote (auth or protection)"; exit 5 ;;
  esac
  echo "ship: push failed ($class)"
  exit 1
}

push_repairable() {
  [ "$(cat tmp/push.class 2>/dev/null)" = hook ]
}

publish() {
  local n branch subject open
  n="$(ticket_number)" || exit 2
  branch="$(git rev-parse --abbrev-ref HEAD)"
  mkdir -p tmp
  rm -f tmp/push.class
  [ "$(git rev-parse "origin/$branch" 2>/dev/null)" = "$(git rev-parse HEAD)" ] || push_branch "$branch"
  open="$(gh pr list --state open --head "$branch" --json number --jq '.[0].number // empty')" \
    || { echo "ship: gh pr list failed"; exit 1; }
  if [ -n "$open" ]; then
    echo "ship: PR #$open already open for $branch"
    exit 0
  fi
  subject="$(git log -1 --format=%s)"
  gh pr create --base "$base" --head "$branch" --title "$subject" --body "Closes #$n" \
    || { echo "ship: gh pr create failed"; exit 1; }
}

case "${1:-}" in
  done-check) done_check ;;
  no-change) no_change ;;
  publish) publish ;;
  push-repairable) push_repairable ;;
  *) echo "usage: ship.sh done-check|no-change|publish|push-repairable"; exit 2 ;;
esac
