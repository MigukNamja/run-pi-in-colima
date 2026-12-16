#!/usr/bin/env bash
set -u

judged_tree() {
  local judged
  judged="$(cat tmp/covcapture.tree 2>/dev/null)"
  [ -n "$judged" ] && [ "$judged" = "$(git rev-parse 'HEAD^{tree}')" ] && printf '%s' "$judged"
  return 0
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

remote_has_head() {
  [ "$(git ls-remote origin "refs/heads/$1" 2>/dev/null | cut -f1)" = "$(git rev-parse HEAD)" ]
}

verify_published() {
  local branch="$1" remote pr
  remote="$(git ls-remote origin "refs/heads/$branch" 2>/dev/null | cut -f1)"
  [ "$remote" = "$(git rev-parse HEAD)" ] || { echo "ship: verify failed, origin has ${remote:-no} $branch, expected $(git rev-parse HEAD)"; exit 1; }
  pr="$(gh pr list --state open --head "$branch" --json number --jq '.[0].number // empty')" || { echo "ship: verify failed, gh pr list failed"; exit 1; }
  [ -n "$pr" ] || { echo "ship: verify failed, no open PR for $branch"; exit 1; }
}

publish_sync() {
  local rc=0
  sync_base || rc=$?
  case "$rc" in
    0) return 0 ;;
    8) nothing_left "$1"; exit $? ;;
  esac
  exit "$rc"
}

publish_existing() {
  verify_published "$1"
  pr_ready "$1" || exit $?
  echo "ship: PR #$2 already open for $1"
  exit 0
}

publish_new() {
  local subject
  subject="$(git log -1 --format=%s)"
  remote_has_base
  case $? in
    0) ;;
    2) base_unreachable; exit 1 ;;
    *) base_refusal; exit 6 ;;
  esac
  gh pr create --base "$base" --head "$1" --title "$subject" --body "Closes #$2" \
    || { echo "ship: gh pr create failed"; exit 1; }
  verify_published "$1"
  pr_ready "$1" || exit $?
}

publish() {
  local n branch open
  n="$(ticket_number)" || exit 2
  branch="$(git rev-parse --abbrev-ref HEAD)"
  rm -f tmp/push.class tmp/base.refusal "$CONFLICT_FILE"
  mkdir -p tmp
  reap_stale_publisher
  echo "$$" > tmp/publish.pid
  trap 'rm -f tmp/publish.pid' EXIT
  publish_sync "$n"
  remote_has_head "$branch" || push_branch "$branch"
  open="$(pr_number "$branch")" || { echo "ship: gh pr list failed"; exit 1; }
  [ -n "$open" ] && publish_existing "$branch" "$open"
  publish_new "$branch" "$n"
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

