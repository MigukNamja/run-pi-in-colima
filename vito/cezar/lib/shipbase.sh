#!/usr/bin/env bash
set -u

CONFLICT_FILE=tmp/rebase.conflict
SYNC_KEEP="${SHIP_SYNC_KEEP:-0}"

rebase_in_progress() {
  local dir
  for dir in rebase-merge rebase-apply; do
    if [ -e "$(git rev-parse --git-path "$dir" 2>/dev/null)" ]; then echo "$dir"; return 0; fi
  done
  echo none
}

unmerged_files() { git diff --name-only --diff-filter=U; }

base_tip() { git rev-parse --verify --quiet "refs/remotes/origin/$base" 2>/dev/null; }

fetch_base() { git fetch --quiet origin "refs/heads/$base:refs/remotes/origin/$base" >/dev/null 2>&1; }

record_forkpoint() {
  local want
  want="$(git merge-base "refs/remotes/origin/$base" HEAD 2>/dev/null)"
  [ -n "$want" ] || return 1
  printf '%s\n' "$want" > tmp/fork.sha
}

after_rebase() {
  record_forkpoint || { echo "ship: rebased, but the fork point cannot be read"; return 1; }
  [ "$(git rev-list --count "refs/remotes/origin/$base..HEAD" 2>/dev/null)" = 0 ] \
    && { echo "ship: origin/$base already carries this change after the rebase"; return 8; }
  echo "ship: rebased onto the tip of origin/$base"
}

record_conflict() {
  { printf '%s\n' "ship: origin/$base moved and this change does not merge onto it:"
    printf '%s\n' "$1"
    printf '%s\n' "ship: resolve the files named above with 'ship.sh sync-base', then publish again"
  } > "$CONFLICT_FILE"
  cat "$CONFLICT_FILE"
}

continue_rebase() {
  GIT_EDITOR=true git rebase --continue > tmp/rebase-out.txt 2>&1 || { tail -n 20 tmp/rebase-out.txt; return 1; }
  after_rebase
}

finish_rebase() {
  local files
  files="$(unmerged_files)"
  [ -n "$files" ] || { continue_rebase; return $?; }
  [ "$SYNC_KEEP" = 1 ] || git rebase --abort >/dev/null 2>&1
  record_conflict "$files"
  return 7
}

start_rebase() {
  if git rebase "$1" > tmp/rebase-out.txt 2>&1; then after_rebase; return $?; fi
  [ "$(rebase_in_progress)" = none ] && { tail -n 20 tmp/rebase-out.txt; return 1; }
  finish_rebase
}

sync_base() {
  local tip
  fetch_base
  tip="$(base_tip)"
  [ -n "$tip" ] || { echo "ship: cannot read origin/$base, not rebasing"; return 0; }
  [ "$(rebase_in_progress)" = none ] || { finish_rebase; return $?; }
  if [ "$(git merge-base HEAD "$tip" 2>/dev/null)" = "$tip" ]; then echo "ship: already on the tip of origin/$base"; return 0; fi
  if [ -n "$(git status --porcelain --untracked-files=no)" ]; then echo "ship: the tree is dirty, not rebasing onto origin/$base"; return 0; fi
  echo "ship: origin/$base moved; rebasing onto $(git rev-parse --short "$tip")"
  start_rebase "$tip"
}

forkpoint() {
  fetch_base
  record_forkpoint || { echo "ship: cannot read a fork point for this run" >&2; return 1; }
  cat tmp/fork.sha
}

pr_number() { gh pr list --state open --head "$1" --json number --jq '.[0].number // empty'; }

pr_mergeable() { gh pr view "$1" --json mergeable --jq '.mergeable // empty' 2>/dev/null; }

wait_mergeable() {
  local tries=0 state
  state="$(pr_mergeable "$1")"
  while [ "$state" = UNKNOWN ] && [ "$tries" -lt "${SHIP_PR_MERGE_TRIES:-4}" ]; do
    tries=$((tries + 1))
    sleep "${SHIP_PR_MERGE_WAIT:-5}"
    state="$(pr_mergeable "$1")"
  done
  printf '%s' "$state"
}

rebase_again() {
  echo "ship: PR #$2 conflicts with $base; rebasing onto it and pushing again"
  sync_base || return $?
  push_branch "$1"
}

pr_ready() {
  local branch="$1" pr round=0 rc=0
  pr="$(pr_number "$branch")" || { echo "ship: gh pr list failed"; return 1; }
  [ -n "$pr" ] || return 0
  while :; do
    case "$(wait_mergeable "$pr")" in
      CONFLICTING)
        [ "$round" = 0 ] || { echo "ship: PR #$pr still conflicts with $base after a rebase"; return 7; }
        round=1
        rebase_again "$branch" "$pr" || return $?
        ;;
      *) return 0 ;;
    esac
  done
}