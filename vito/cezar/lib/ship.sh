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

judged_tree() {
  local judged
  judged="$(cat tmp/covcapture.tree 2>/dev/null)"
  [ -n "$judged" ] && [ "$judged" = "$(git rev-parse 'HEAD^{tree}')" ] && printf '%s' "$judged"
  return 0
}

push_branch() {
  local branch="$1" out=tmp/push-out.txt attempt class judged
  mkdir -p tmp
  judged="$(judged_tree)"
  for attempt in 1 2 3; do
    PREPUSH_SUITE_JUDGED_TREE="$judged" git push -u --force-with-lease="refs/heads/$branch" origin "HEAD:refs/heads/$branch" > "$out" 2>&1 && return 0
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

env_refusal() {
  awk '
    function verdict(   line, w) {
      if (sec == "" || last !~ /^   FAIL /) return
      n++
      line = last
      sub(/^ +/, "", line)
      split(line, w, " ")
      if (w[2] != sec) { unexplained = 1; return }
      if (last ~ /the step cannot run here: /) { if (!first) first = last; return }
      if (sec in why) { if (!first) first = why[sec] } else unexplained = 1
    }
    /^== [a-z-]+[ \t]*$/ { verdict(); sec = ($2 == "summary" ? "" : $2); last = ""; next }
    sec != "" {
      if ($0 ~ /[^ \t]/) last = $0
      if (last ~ /^   zanity version is [^ ]+ but vito\/cezar\/lib\/tools\.list pins [^ ]+;/) why[sec] = last
      else if (last ~ /^   gate-verdict: / && last ~ /"failureClass":"infra"/) why[sec] = last
    }
    END { verdict(); if (n > 0 && !unexplained) { sub(/^[ \t]+/, "", first); print first; exit 0 } exit 1 }
  ' "$1"
}

push_environment() {
  local class why
  class="$(cat tmp/push.class 2>/dev/null)"
  [ "$class" = hook ] || { echo "not environment: the push failed as ${class:-unclassified}, not at the pre-push gates"; return 1; }
  [ -s tmp/push-out.txt ] || { echo "not environment: no refused-push output to classify"; return 1; }
  why="$(env_refusal tmp/push-out.txt)" || { echo "not environment: the gates also refused a step no environment cause explains"; return 1; }
  echo "environment: the pre-push gates refused for a reason no code change can answer: $why"
}

verify_published() {
  local branch="$1" remote pr
  remote="$(git ls-remote origin "refs/heads/$branch" 2>/dev/null | cut -f1)"
  [ "$remote" = "$(git rev-parse HEAD)" ] || { echo "ship: verify failed, origin has ${remote:-no} $branch, expected $(git rev-parse HEAD)"; exit 1; }
  pr="$(gh pr list --state open --head "$branch" --json number --jq '.[0].number // empty')" || { echo "ship: verify failed, gh pr list failed"; exit 1; }
  [ -n "$pr" ] || { echo "ship: verify failed, no open PR for $branch"; exit 1; }
}

descendants() {
  local c
  for c in $(pgrep -P "$1" 2>/dev/null); do
    descendants "$c"
    echo "$c"
  done
}

proc_cwd() {
  readlink "/proc/$1/cwd" 2>/dev/null || lsof -a -p "$1" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p'
}

proc_cmdline() {
  if [ -r "/proc/$1/cmdline" ]; then tr '\0' ' ' < "/proc/$1/cmdline"; else ps -o command= -p "$1" 2>/dev/null; fi
}

reap_stale_publisher() {
  local old cwd pid
  old="$(cat tmp/publish.pid 2>/dev/null)"
  case "$old" in '' | *[!0-9]*) return 0 ;; esac
  [ "$old" != "$$" ] || return 0
  cwd="$(proc_cwd "$old")"
  [ -n "$cwd" ] && [ "$cwd" = "$PWD" ] && proc_cmdline "$old" | grep -q 'ship.sh' || return 0
  echo "ship: a publish from an earlier run (pid $old) is still alive in this worktree; stopping it and its hook so two suites never share one tree"
  for pid in $(descendants "$old") "$old"; do kill -TERM "$pid" 2>/dev/null; done
  sleep 2
  for pid in $(descendants "$old") "$old"; do kill -KILL "$pid" 2>/dev/null; done
}

remote_has_head() {
  [ "$(git ls-remote origin "refs/heads/$1" 2>/dev/null | cut -f1)" = "$(git rev-parse HEAD)" ]
}

remote_has_base() {
  local refs
  refs="$(git ls-remote origin "refs/heads/$base" 2>/dev/null)" || return 2
  [ -n "$refs" ]
}

base_ways_out() {
  echo "push the base branch (git push -u origin $base) or fork this run from main"
}

base_unreachable() {
  echo "ship: cannot reach origin, cannot tell whether the base branch $base is a branch there"
}

base_refusal() {
  echo "ship: refusing to open a PR, the base branch $base is not on origin: $(base_ways_out)" > tmp/base.refusal
  cat tmp/base.refusal
}

base_check() {
  remote_has_base
  case $? in
    0) echo "ship: the base branch $base is on origin" ;;
    2) base_unreachable; exit 1 ;;
    *) echo "ship: not on origin: the base branch $base, $(base_ways_out)"; exit 1 ;;
  esac
}

publish() {
  local n branch subject open
  n="$(ticket_number)" || exit 2
  branch="$(git rev-parse --abbrev-ref HEAD)"
  rm -f tmp/push.class tmp/base.refusal
  mkdir -p tmp
  reap_stale_publisher
  echo "$$" > tmp/publish.pid
  trap 'rm -f tmp/publish.pid' EXIT
  remote_has_head "$branch" || push_branch "$branch"
  open="$(gh pr list --state open --head "$branch" --json number --jq '.[0].number // empty')" \
    || { echo "ship: gh pr list failed"; exit 1; }
  if [ -n "$open" ]; then
    verify_published "$branch"
    echo "ship: PR #$open already open for $branch"
    exit 0
  fi
  subject="$(git log -1 --format=%s)"
  remote_has_base
  case $? in
    0) ;;
    2) base_unreachable; exit 1 ;;
    *) base_refusal; exit 6 ;;
  esac
  gh pr create --base "$base" --head "$branch" --title "$subject" --body "Closes #$n" \
    || { echo "ship: gh pr create failed"; exit 1; }
  verify_published "$branch"
}

case "${1:-}" in
  done-check) done_check ;;
  no-change) no_change ;;
  base-check) base_check ;;
  publish) publish ;;
  push-repairable) push_repairable ;;
  push-environment) push_environment ;;
  *) echo "usage: ship.sh done-check|no-change|base-check|publish|push-repairable|push-environment"; exit 2 ;;
esac
