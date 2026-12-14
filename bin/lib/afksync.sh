
afksync_in_progress() {
  local p
  git rev-parse -q --verify MERGE_HEAD >/dev/null 2>&1 && return 0
  git rev-parse -q --verify CHERRY_PICK_HEAD >/dev/null 2>&1 && return 0
  git rev-parse -q --verify REVERT_HEAD >/dev/null 2>&1 && return 0
  for p in rebase-merge rebase-apply; do
    if [[ -d "$(git rev-parse --git-path "$p" 2>/dev/null)" ]]; then return 0; fi
  done
  return 1
}

afksync_clear_stale_auto_merge() {
  git rev-parse -q --verify AUTO_MERGE >/dev/null 2>&1 || return 0
  git update-ref -d AUTO_MERGE >/dev/null 2>&1 \
    || die "a stale AUTO_MERGE ref is set and could not be cleared — remove it by hand (git update-ref -d AUTO_MERGE), then relaunch."
  printf '%s\n' "note: cleared a stale AUTO_MERGE ref — no merge, cherry-pick, revert or rebase was in progress (its writer left it behind after finishing)." >&2
  return 0
}

afksync_scope_note() {
  local branch="afk/staging" base out rc=0
  git rev-parse -q --verify "refs/heads/${branch}" >/dev/null 2>&1 || return 0
  command -v node >/dev/null 2>&1 || return 0
  [[ -f "afk-run/src/diffcov.mjs" ]] || return 0
  base="$(git merge-base main "${branch}" 2>/dev/null)" || return 0
  [[ -n "$base" ]] || return 0
  out="$(node afk-run/src/diffcov.mjs --scope-check --root . --base "$base" --head "${branch}" 2>&1 >/dev/null)" || rc=$?
  if ! grep -q "^diffcov: " <<<"$out"; then
    printf '%s\n' "note: the advisory scope check gave no verdict (rc $rc) — the landing may still refuse untraceable, with no warning here." >&2
    return 0
  fi
  grep -q "^diffcov: refuse (untraceable)" <<<"$out" || return 0
  printf '%s\n' "note: advisory scope check — the pending ${branch} strand touches shell no boundary capture can measure, so its landing will refuse (kind untraceable) and need a human merge:" >&2
  printf '%s\n' "$out" >&2
  return 0
}

afksync_queue_scope_note() {
  local out
  command -v node >/dev/null 2>&1 || return 0
  [[ -f afk-run/src/scopenotice.mjs ]] || return 0
  out="$(node afk-run/src/scopenotice.mjs --root . 2>/dev/null)" || return 0
  [[ -n "$out" ]] || return 0
  printf '%s\n' "$out" >&2
  return 0
}

afksync_preflight() {
  local head lock
  head="$(git rev-parse --abbrev-ref HEAD 2>/dev/null)" \
    || die "not a git repository (or git unreachable) — the AFK run's work must sync back into a clone."
  if [[ -z "$head" || "$head" == "HEAD" ]]; then
    die "detached HEAD — the end-of-run sync merge targets no branch. git checkout <branch> (where the run's work should land), then relaunch."
  fi
  if afksync_in_progress; then
    die "a merge is already in progress (MERGE_HEAD/AUTO_MERGE set, or a stopped cherry-pick/revert/rebase) — finish it (resolve, git add, git commit) or undo it (git merge --abort, git cherry-pick --abort, git revert --abort, git rebase --abort), then relaunch."
  fi
  lock="$(git rev-parse --git-path index.lock 2>/dev/null)" || lock=".git/index.lock"
  if [[ -n "$lock" && -e "$lock" ]]; then
    die "$lock exists — make sure no git process is running, then remove it and relaunch."
  fi
  if [[ -n "$(git status --porcelain --untracked-files=no 2>/dev/null)" ]]; then
    die "uncommitted changes in this clone — commit or stash them first: the end-of-run sync merge refuses a dirty clone, and its real error is swallowed upstream (the #158 crash)."
  fi
  afksync_cache_check
  afksync_clear_stale_auto_merge
  afksync_scope_note
  afksync_queue_scope_note
  return 0
}

afksync_cache_check() {
  local mod=.sandcastle/afksync/afksync-mergedtree.mjs
  [[ -f "$mod" ]] || return 0
  node "$mod" --check || die "the dependency cache is cold — the end-of-run sync would refuse and download nothing, so no ticket runs: run the command above, then relaunch."
}

afksync_scan() {
  local f="$1" branch
  [[ -f "$f" ]] || return 1
  grep -qE "\(FiberFailure\) SyncError|SyncError: Merge of '" "$f" || return 1
  branch="$(sed -nE "s/^SyncError: Merge of '([^']+)' onto .*/\1/p" "$f" | head -1)"
  [[ -n "$branch" ]] || return 1
  printf '%s\n' "$branch"
  return 0
}

# afksync_guide_text BRANCH MID_MERGE
#   The recovery guide's full text on STDOUT — the ONE definition of the
afksync_guide_text() {
  local branch="$1" mid="$2"
  printf '%s\n' "==> The AFK run's sync back onto main failed; your work is safe."
  printf '%s\n' "    The upstream runner swallows git's real error; these steps recover it. Nothing has been deleted."
  printf '%s\n' ""
  printf '%s\n' "    Preserved branch: ${branch}"
  printf '%s\n' ""
  printf '%s\n' "    Step 0 — check whether the failed merge left your clone mid-merge:"
  printf '%s\n' "        git rev-parse -q --verify MERGE_HEAD"
  if [[ "$mid" == 1 ]]; then
    printf '%s\n' "      It IS mid-merge — finish it (resolve, git add, git commit) or undo it (git merge --abort) FIRST:"
  else
    printf '%s\n' "      (Clean — no half-done merge. Continue.)"
  fi
  printf '%s\n' ""
  printf '%s\n' "    Step 1 — run the merge yourself; this time git prints WHY it failed:"
  printf '%s\n' "        git merge ${branch}"
  printf '%s\n' ""
  printf '%s\n' "    Step 2 — react to what git said:"
  printf '%s\n' "        conflict           → resolve the marked files, git add them, git commit"
  printf '%s\n' "        uncommitted/dirty  → commit or stash your local changes first, then retry the merge"
  printf '%s\n' "        index.lock exists  → make sure no git process is running, then remove .git/index.lock and retry"
  printf '%s\n' ""
  printf '%s\n' "    Step 3 — once the merge has landed, remove the preserved branch:"
  printf '%s\n' "        git branch -D ${branch}"
  printf '%s\n' ""
  printf '%s\n' "    Then re-run ./bin/afk.sh when convenient. If the merge keeps failing, paste"
  printf '%s\n' "    git log --oneline -3 ${branch} on issue #158 — that is the evidence the"
  printf '%s\n' "    root-cause diagnosis (the needs-info runbook there) still needs."
  return 0
}

afksync_guide() {
  local branch="$1" mid="$2" log="${3:-}" text
  text="$(afksync_guide_text "$branch" "$mid")" || text=""
  if [[ -n "$log" ]]; then
    if ! printf '%s\n' "$text" >>"$log" 2>/dev/null; then
      printf '%s\n' "afksync: the recovery guide could not be written to $log — the console copy below is the only one." >&2
    fi
    printf '%s\n' "${text%%$'\n'*}" >&2                    # the console keeps only the header
  else
    printf '%s\n' "$text" >&2
  fi
  return 0
}

afksync_cli() {
  case "${1:-}" in
    --preflight) afksync_preflight ;;
    *) die "usage: bash bin/lib/afksync.sh --preflight — the module's only CLI mode; re-run it to gate an AFK launch (exit 0 = launch-safe; non-zero = the named repair on stderr)" ;;
  esac
}
if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  die() { printf '%s\n' "$*" >&2; exit 1; }
  afksync_cli "$@"
fi
