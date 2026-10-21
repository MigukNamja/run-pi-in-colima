# errtrap.sh — report-only ERR banner for bin/init-repo.sh (#160)
#
# Owner: the INSTALLER's failure path. Installer-private: not in the
# shipped-files set (launchers keep their own error surfaces; provisioned
# repos never receive this module).
#
# The problem (the #159 class): under `set -euo pipefail` any unguarded
# failed command — a hashing substitution, a parse, a probe — kills the
# installer with the failing utility's stderr and NO context: no phase, no
# step, no remedy. That cost a user report plus an archaeology dig.
#
# The contract (report-only — outcomes never change):
#   - A failure that set -e would abort now dies WITH a banner: failing
#     file:line, the phase (errtrap_phase call sites), the last info line as
#     "last step:", and the re-run hint. Exit status is the original
#     command's — the handler never rewrites it.
#   - Guarded contexts NEVER fire the trap — bash semantics: the ERR trap
#     does not fire for a command in an `if`/`while` condition, or left of
#     `||`/`&&`. Explicit `|| die "…"` policies (keygate's pk_parse, the
#     #160-hardened image_hash_compute sites) keep their exact wording and
#     behavior. The trap only adds diagnosis where there was silence.
#   - Success paths are byte-silent: info() records one variable; nothing is
#     printed unless something failed.
#   - Subshells (command substitutions, ( ) groups) NEVER banner: the trap
#     body exits with the ORIGINAL status, silently, when BASH_SUBSHELL > 0.
#     A subshell is where value-returning helpers live — nodedeps'
#     nd_esbuild_mismatch returns 1 to say "tree fine" — and pre-4.4 bash
#     (macOS ships 3.2) does NOT extend the caller's -e-ignored `||` context
#     into the $( ) subshell, so the trap fired there for those LEGITIMATE
#     returns: a bogus banner (wrong file — the name is pinned at arm time;
#     stale phase) that exited only the subshell while the run continued
#     under an ERROR banner (#178, seen live). Real failures still banner
#     exactly once — the parent, at the assignment line, wherever the
#     substitution's status is OBSERVABLE (bare `X="$(…)"`, if/while, a
#     ||/&& arm); a caller's own `|| die` keeps its wording. A status masked
#     by its consumer (`fn "$(…)"` returning 0, `local x="$(…)"` = 0) was
#     already silent before this module — none exist here (audited #178);
#     if one is ever added, give it an explicit `|| die`, not the trap.
#     (Replaces the old "double-print": one banner, correctly attributed.)
#
# Mechanics: `set -E` (errtrace) so the trap fires inside the phase modules
# (functions), not just at the top level; subshells inherit it. $LINENO is
# read at trap time (single-quoted body). Bash quirk (observed, pinned by
# test): inside a function the ERR trap's LINENO reports the CALL SITE line,
# not the failing line inside the body — close enough for archaeology, since
# the phase name and "last step:" carry the real context.
# Color: none — see errtrap_on_err.
#
# Steps record themselves: info() gains one tail call (errtrap_record), the
# phase dispatch sites gain one errtrap_phase line before each entry —
# additive, no reordering. Nothing here reads files or mutates state beyond
# three variables.
#
# Dependencies: none (defines everything it uses). Sourced by
# bin/init-repo.sh AFTER die()/info() exist, BEFORE any phase work. bash
# 3.2-safe (no namerefs, no mapfile), set -u-safe.
#
# Misses: guarded-context failures keep their own reporting (by design);
# `exit` inside a trap fires no EXIT trap — none is installed; Windows-style
# SIGKILL diagnostics are impossible (no trap runs).

# No-ops until errtrap_install runs (info() may be called before install in
# a future reorder — record must never break the caller).
ERRTRAP_INSTALLED=0
ERRTRAP_PHASE=""
ERRTRAP_LAST_INFO=""
errtrap_script=""

# errtrap_record MESSAGE...
#   Called as the tail of info(): remembers the last step banner printed.
#   Never fails, never prints. Called from the phase modules through the
#   installer's info() — one variable write per info line.
errtrap_record() {
  [[ "$ERRTRAP_INSTALLED" -eq 1 ]] || return 0
  ERRTRAP_LAST_INFO="$*"
  return 0
}

# errtrap_phase NAME
#   Names the phase now running — called by bin/init-repo.sh immediately
#   before each phase dispatch (and before the installer-side build/verify
#   section). The banner renders it as "phase:"; an unset phase renders no
#   phase line (early failures — arg parsing — predate any phase).
errtrap_phase() {
  ERRTRAP_PHASE="$*"
  return 0
}

# errtrap_on_err STATUS LINE
#   The trap body. Prints the banner to stderr, then exits with the
#   ORIGINAL status — set -e's outcome, unchanged. STATUS comes from $? at
#   trap time; LINE from $LINENO (both single-quoted in the trap string).
#   Inside a subshell (BASH_SUBSHELL > 0) it prints NOTHING and exits with
#   the original status: see the contract above (#178).
errtrap_on_err() {
  local st="$1" line="$2"
  if [[ "${BASH_SUBSHELL:-0}" -gt 0 ]]; then
    exit "$st"
  fi
  # Self-contained on purpose: no color or helper borrowed from the installer
  # (a handler that dies on unbound RED would be ironic). "ERROR:" matches
  # the installer's die() prefix so the banner reads like the house voice.
  printf '%s\n' "ERROR: installer step failed (status ${st}) at ${errtrap_script}:${line}" >&2
  if [[ -n "$ERRTRAP_PHASE" ]]; then
    printf '%s\n' "    phase: ${ERRTRAP_PHASE}" >&2
  fi
  if [[ -n "$ERRTRAP_LAST_INFO" ]]; then
    printf '%s\n' "    last step: ${ERRTRAP_LAST_INFO}" >&2
  fi
  printf '%s\n' "    re-run bin/init-repo.sh — it is idempotent; if this repeats, fix the underlying issue first." >&2
  exit "$st"
}

# errtrap_install
#   Turns on errtrace and arms the trap. errtrace is the load-bearing half:
#   without it the ERR trap does not fire inside functions — and the phases
#   ARE functions, so a bare `set -e` trap would only ever banner top-level
#   failures (the rare kind). Guarded contexts stay trap-exempt in both
#   modes (bash semantics — see the contract above).
#   The failing script's name comes from BASH_SOURCE[1] (the installer, at
#   the call site of the trap arm — one frame up from this module).
errtrap_install() {
  set -E
  errtrap_script="${BASH_SOURCE[1]##*/}"
  trap 'errtrap_on_err $? $LINENO' ERR
  ERRTRAP_INSTALLED=1
  return 0
}
