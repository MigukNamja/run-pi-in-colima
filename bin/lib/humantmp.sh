# humantmp.sh — provisioning of the ephemeral shared human location (issue
# #154): tmp/ at the target repo's root, where the agent places files the
# human should see (finding files, reports — GLOSSARY: "ephemeral shared
# human location"; never a git object, never tested). The manual bootstrap
# (161b5c7) created the dir + the root-.gitignore line in THIS repo only; a
# foreign target repo provisioned by bin/init-repo.sh got neither. No mount
# work: worktree sandbox mode bind-mounts the git worktree at
# /home/agent/workspace, so a host-side tmp/ is automatically visible in the
# sandbox — nothing changes in the images.
#
# ensure_human_tmp   (zero args; cwd-relative — the installer calls it after
#                     cd "$REPO", so tmp/ and .gitignore are the repo root's)
#   Creates tmp/ (idempotent; existing content is never cleared or rewritten)
#   and ensures the repo-root .gitignore ignores tmp/, merge-with-preservation
#   (the #35 .dockerignore posture): the file is created if absent, user lines
#   are never rewritten, reordered or removed, and a missing trailing newline
#   is terminated first (no glued lines). The guard is an exact-line match on
#   the spelling set {tmp/, tmp, /tmp/, /tmp} — tmp/ is what 161b5c7 used, so
#   the self-host re-run is the concrete no-duplicate case — modulo TRAILING
#   whitespace: git itself strips trailing spaces and CR from ignore patterns,
#   so "tmp/ " and a CRLF "tmp/\r" already ignore the directory and must not
#   gain a duplicate. LEADING whitespace is deliberately NOT tolerated: git
#   does not strip it, so " tmp/" does NOT ignore tmp/ and such a file
#   correctly gains our line (the channel must actually be ignored). Any
#   other spelling (a commented "# tmp/", tmp/*, negations) is not ours to
#   reason about: the installer never rewrites or "fixes" user lines — it
#   appends its own and lets git's last-match-wins settle it.
#   When the installer does append (or create) it writes a keygate-style
#   marker comment above the line so the block is self-identifying; when a
#   user's own tmp/ line already exists, NOTHING is added — no marker, no
#   duplicate: the installer does not claim ownership of a line it did not
#   write.
#   --clean policy (first-class decision, #154): BOTH the dir and the line are
#   left in place. tmp/ is a human communication channel, not installer
#   machinery — uninstalling must not destroy files the human may not have
#   read (the user-authored-content survival rule test/clean.test.mjs pins) —
#   and removing a generic tmp/ line from a user's .gitignore could un-ignore
#   a tmp/ directory of their own, changing the meaning of a file the
#   installer only borrowed.
#   Status on stdout (the caller captures it and owns the messaging):
#     ""         the tmp/ line already existed — nothing added
#     "created"  .gitignore did not exist; created with the marked block only
#     "appended" marked block appended to an existing .gitignore
#   Non-zero on failure (mkdir or the gitignore write refused — e.g. a file
#   named tmp or an unwritable .gitignore blocks the path); diagnostics go to
#   stderr, never stdout. The module calls NO installer helper (info/warn/die
#   are defined in bin/init-repo.sh — calling them would put a humantmp →
#   init-repo edge in the module graph, an A1 cycle with the source edge),
#   the same emit-nothing discipline as dockerignore.sh.
#   Sourced by bin/init-repo.sh alone; installer-private (never shipped, never
#   in the shipped-files manifest — bin/lib/shipmanifest.sh). Exercised offline by test/humantmp.test.mjs.

HUMANTMP_MARKER="# --- added by bin/init-repo.sh: ephemeral shared human location (GLOSSARY) ---"

ensure_human_tmp() {
  if ! mkdir -p tmp; then
    printf 'ensure_human_tmp: cannot create tmp/ — does a non-directory named tmp block the path?\n' >&2
    return 1
  fi
  if [[ -f .gitignore ]]; then
    # The covering spellings (tmp/ = the 161b5c7 self-host line, plus the
    # broader tmp, /tmp/, /tmp), modulo TRAILING whitespace — git strips
    # trailing spaces/CR from ignore patterns, so those variants already
    # ignore the directory and must not gain a duplicate. Leading whitespace
    # is NOT tolerated: git does not strip it, so " tmp/" ignores nothing and
    # correctly falls through to the append (the installer never rewrites or
    # "fixes" user lines).
    if grep -Eq '^(tmp/|tmp|/tmp/|/tmp)[[:space:]]*$' .gitignore; then
      return 0
    fi
    # A file with no trailing newline would concatenate with the appended
    # block onto its last user line — terminate it first. A 0-byte file takes
    # no terminator (no leading blank line).
    if [[ -s .gitignore ]] && [[ "$(tail -c 1 .gitignore)" != "" ]]; then
      printf '\n' >> .gitignore || return 1
    fi
    { printf '%s\n' "$HUMANTMP_MARKER"; printf '%s\n' 'tmp/'; } >> .gitignore || return 1
    printf 'appended\n'
  else
    { printf '%s\n' "$HUMANTMP_MARKER"; printf '%s\n' 'tmp/'; } > .gitignore || return 1
    printf 'created\n'
  fi
}
