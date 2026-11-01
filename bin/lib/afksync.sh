# afksync.sh — the AFK run's failed-sync recovery guide (#162; #158 option c)
#
# Owner: the AFK launcher's failure path. Shipped to provisioned repos next to
# bin/afk.sh (which sources it before the run), written by the installer's
# AFK-slice ship step, listed in bin/lib/shipmanifest.sh (the #161 lesson: a manifest
# entry without a writer dies at the fresh-install verify loop).
#
# The problem: main.mts's branch strategy is merge-to-head — when the
# upstream runner's sync merge onto main fails, `@ai-hero/sandcastle` throws
# a `(FiberFailure) SyncError` with git's REAL stderr swallowed, and the run
# ends in a ~40-line uncaught-exception wall whose embedded retry runbook is
# incomplete (a mid-merge state makes `git branch -D` refuse; a blind retry
# compounds the state). Recovery became manual branch surgery with no
# diagnosis. This module answers the wall with a humane recovery guide
# instead.
#
# The contract (guide, not auto-repair):
#   - The launcher runs main.mts WITHOUT exec (so there is a post-run
#     moment), tees stderr to a capture file, preserves the child's exit
#     code, and calls afksync_scan on non-zero exits (quietly passing
#     interrupts through). The scan/guide pair never runs git, never
#     deletes, never retries — they read a file and print text. The one
#     exception is afksync_preflight (#158 root cause): read-only git
#     (rev-parse/status), run at launch, refusing with a named repair when
#     the clone is in a state the end-of-run sync merge cannot survive.
#   - afksync_scan rc 0 means the capture matches the sync-failure
#     signature AND yields the preserved branch name on stdout. Anything
#     else is rc 1 (not our shape — the launcher prints one short pointer
#     line instead of inventing a diagnosis).
#   - afksync_guide dispatches the recovery guide (#263): with a LOG arg the
#     full text appends to the human log and the console keeps only the
#     1-line header; without one it falls back to printing the full text to
#     STDERR (the pre-#263 behavior — verbose, never silent). The mid-merge
#     bit is computed by the caller (`git rev-parse -q --verify MERGE_HEAD`)
#     so tests don't need a git repo.
#   - The diagnostic gold is step 1: the HUMAN runs `git merge <branch>` and
#     git's real stderr (conflict / dirty tree / lock) finally reaches the
#     screen. The guide branches on what git said — including the warning
#     that .git/index.lock may only be removed when no git process runs.
#
# Dependencies: none beyond sed/grep (everywhere git itself runs). bash
# 3.2-safe, set -u-safe.
#
# Misses: upstream message drift (a reworded SyncError stops matching —
# scan returns rc 1 and the launcher degrades to the short pointer line,
# never to a wrong guide); the actual merge outcome (the human performs it).
#
# CLI mode (#189): the module is both SOURCED (bin/afk.sh calls
# afksync_preflight as a function with its own die) and EXEC'd
# (`bash bin/lib/afksync.sh --preflight` — the runner, .sandcastle/main.mts,
# does exactly that before run()). Launcher and runner must share ONE
# definition of dirty/mid-merge/detached/locked — they diverge within a month
# otherwise, and a TypeScript reimplementation in main.mts was the exact
# divergence the #189 work order forbids. Exit 0 = launch-safe; non-zero =
# the same named repair on stderr the launcher prints. The dispatch is a
# single case: any other argv (or no argv) refuses with the usage — never a
# silent exit 0, which would read as "launch-safe".
#
# Since #188 the runner calls a SECOND time: main.mts owns the end-of-run
# sync (branchStrategy afk/staging; since #267 a clean non-ff reconcile-
# merges itself behind gates — ADR-0014 — everything else still ff-only),
# so the preflight re-runs right before the merge — a tree dirtied DURING
# the run is the incident's exact shape, and this module's named repair is
# the classification the runner relays verbatim. The launcher's scan/guide
# below stays as the backstop for upstream-internal failures (the worktree
# merge onto the staging branch), whose signature can never be produced by
# the runner's own sync.

# afksync_preflight
#   Launch-time gate (#158 root cause: uncommitted changes in the host
#   clone). The runner's sync merge fires at END of run, merges into THIS
#   clone against the current HEAD, and swallows git's real error on
#   refusal — a detached/mid-merge/locked/dirty clone turns a finished run
#   into branch surgery. Refuse HERE, at launch, before the run burns an
#   hour; each refusal names the exact repair, in the guide's vocabulary.
#   Read-only git (rev-parse/status); rc 0 = launch-safe; die is
#   caller-provided (the launcher's).
#   --untracked-files=no on purpose: git's merge refusal triggers on
#   modified TRACKED files; untracked scratch would over-refuse (ignored
#   files never count). The residual case — an untracked file the merge
#   would add — is covered by the guide's step 1, where git names it.
afksync_preflight() {
  local head lock
  head="$(git rev-parse --abbrev-ref HEAD 2>/dev/null)" \
    || die "not a git repository (or git unreachable) — the AFK run's work must sync back into a clone."
  if [[ -z "$head" || "$head" == "HEAD" ]]; then
    die "detached HEAD — the end-of-run sync merge targets no branch. git checkout <branch> (where the run's work should land), then relaunch."
  fi
  if git rev-parse -q --verify MERGE_HEAD >/dev/null 2>&1 || git rev-parse -q --verify AUTO_MERGE >/dev/null 2>&1; then
    die "a merge is already in progress (MERGE_HEAD/AUTO_MERGE set) — finish it (resolve, git add, git commit) or undo it (git merge --abort), then relaunch."
  fi
  lock="$(git rev-parse --git-path index.lock 2>/dev/null)" || lock=".git/index.lock"
  if [[ -n "$lock" && -e "$lock" ]]; then
    die "$lock exists — make sure no git process is running, then remove it and relaunch."
  fi
  if [[ -n "$(git status --porcelain --untracked-files=no 2>/dev/null)" ]]; then
    die "uncommitted changes in this clone — commit or stash them first: the end-of-run sync merge refuses a dirty clone, and its real error is swallowed upstream (the #158 crash)."
  fi
  return 0
}

# afksync_scan CAPTURE_FILE
#   Reads a captured stderr file. rc 0 + branch on stdout when the capture
#   carries the sync-merge-failure signature; rc 1 otherwise (missing file,
#   different failure, or a signature line with no parseable branch — a
#   match without a branch is useless to the guide, so it degrades).
#   The parse is deliberately loose (anything between the quotes): the
#   signature anchors it, and the branch pattern upstream uses
#   (`sandcastle/<ts>-<hex>`) must not be duplicated here — if upstream ever
#   changes its naming, the guide still names whatever branch it was told.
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
#   content, byte-identical to the pre-#263 stderr stream. BRANCH is the
#   preserved temp branch (from afksync_scan); MID_MERGE is 1 when the caller
#   found MERGE_HEAD set in the host clone (the failed merge left the clone
#   mid-merge — the state the upstream message's own retry instructions
#   silently break on), 0 when clean. Step 0 tailors its verdict to the bit;
#   steps 1–3 are the humane version of the upstream wall's runbook, with the
#   ordering pinned: the branch is deleted ONLY after the merge has landed,
#   and the #158 pointer tells the human what evidence the root-cause
#   diagnosis still needs.
afksync_guide_text() {
  local branch="$1" mid="$2"
  printf '%s\n' "==> The AFK run's automatic sync back onto main failed — your work is safe on the preserved branch."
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

# afksync_guide BRANCH MID_MERGE [LOG]
#   Dispatches the guide (#263): with LOG set — the launcher's call — the
#   full text appends to the human log (best-effort, never fails the
#   launcher) and the console keeps ONLY the 1-line header; the same header
#   shape is what the console filter admits from the runner's chains, so the
#   console view is identical either way. Without LOG the pre-#263 behavior
#   stands — the full text to stderr — as the no-log-sink fallback (fail
#   open: verbose, never silent; never the production path).
afksync_guide() {
  local branch="$1" mid="$2" log="${3:-}" text
  text="$(afksync_guide_text "$branch" "$mid")" || text=""
  if [[ -n "$log" ]]; then
    printf '%s\n' "$text" >>"$log" 2>/dev/null || true   # the log keeps the full guide
    printf '%s\n' "${text%%$'\n'*}" >&2                    # the console keeps only the header
  else
    printf '%s\n' "$text" >&2
  fi
  return 0
}

# --- CLI mode (#189) -------------------------------------------------------------
# Exec'd as `bash bin/lib/afksync.sh --preflight` by the runner; the guard keeps
# the block inert when the module is SOURCED (the launchers call
# afksync_preflight as a function with their own die — never this one). The
# preflight runs git in the CURRENT directory: the caller pins cwd to the repo
# root (main.mts passes its repo root explicitly).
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
