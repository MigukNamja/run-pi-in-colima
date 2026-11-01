# shipmanifest.sh — the shipped-files manifest's single owner (#152 phase C1, #59).
#
# Installer-PRIVATE: never shipped to provisioned repos, never a member of
# its own list. Sourced by bin/init-repo.sh, bin/lib/afkslice.sh and
# bin/lib/launchers.sh.
#
# The shipped set has exactly one definition in this file (SHIPMANIFEST_
# ENTRIES). Its three consumers all read it from here:
#   1. the provisioning writer — afkslice.sh's ship step calls shipmanifest_
#      ship; a new entry added to the list is thereby written with no second
#      edit (the #161 class — an entry with no writer — is now structurally
#      impossible: adding to the list IS adding the writer);
#   2. the launchers phase's post-provision verify loop — shipmanifest_verify
#      dies on any missing entry (a provisioning writer that forgets a file
#      dies at install time, not at the launcher's first run);
#   3. the --clean uninstaller — the confirm gate calls shipmanifest_present
#      and the removal leg calls shipmanifest_remove, so uninstall removes
#      exactly what install installs (the herdrrelease.sh-survives-clean
#      regression class).
#
# Surface note (5 functions, deliberately): present and verify are NOT one
# function — present answers "does ANY entry exist in this repo?" (rc only,
# the --clean confirm gate's any-signal question) while verify answers "do
# ALL entries exist here?" and refuses loudly per missing file (the
# post-provision completeness question with a pinned die message). Collapsing
# them would make one caller loop the list itself, reopening a second owner.
#
# Entry ORDER is manifest order (launchers first, then libs); shipmanifest_
# ship copies only the bin/lib entries — the launchers are rendered by the
# launchers phase (#129), never copied. The add-an-entry-equals-add-the-
# writer invariant therefore holds for bin/lib entries; a FUTURE non-bin/lib
# entry must be written by its own provisioning phase (the same way the two
# launchers are rendered), and shipmanifest_verify is the net that catches
# any entry nothing writes — at install time, not at the launcher's first
# run.
#
# Cross-note (#218): the shipped set is NOT the whole install. The AFK runtime
# modules (.sandcastle/afklock.mjs + afksync.mjs — the generated main.mts's
# relative imports) are a second shipped class OUTSIDE this manifest, which
# stays bin/-only on purpose: --clean removes the .sandcastle/ scaffold
# wholesale, so manifest-ing them would silently change --clean semantics
# (dead entries at best). Their writer is afkslice.sh's afkslice_ship_modules
# and their enforcement is afkslice_verify_main_imports (install-time import
# resolution over the INSTALLED main.mts) plus the destination-closure tests
# (test/afkslice.test.mjs, #218 T1/T2). Do NOT "fix" the asymmetry by
# manifest-ing them.
#
# Host helpers consumed, NOT defined here (the caller provides them, as
# everywhere in bin/lib): die, info.

SHIPMANIFEST_ENTRIES=(
  "bin/afk.sh"
  "bin/tui.sh"
  "bin/lib/envcheck.sh"     # launcher helper (#39): quote-aware key preflight
  "bin/lib/herdrrelease.sh" # launcher helper (#20): herdr pane-release seam
  "bin/lib/imagebuild.sh"   # launcher helper (#60): shared build-if-needed policy
  "bin/lib/pimirror.sh"     # launcher helper (ADR-0010, #153): host-version pins
  "bin/lib/nodedeps.sh"     # launcher helper (#138): shared-node_modules platform guard
  "bin/lib/tsname.sh"       # launcher helper (#242): tailnet-name label sanitizer
  "bin/lib/afksync.sh"      # launcher helper (#162): failed-sync recovery guide
  "bin/lib/afklog.awk"      # launcher helper (#179): AFK run-log decorator (awk, host-side)
  "bin/lib/afkmark.mjs"     # launcher helper (#266): byte-window marker re-chunker (node, file-tail-only)
  "bin/lib/afkreport.sh"    # launcher helper (#181): deterministic run-end issue report
  "bin/lib/afklogrotate.sh" # launcher helper (#233): rotate the finished AFK log at success
)

# Print the shipped set, one path per line. bash 3.2-safe, set -u-safe
# (the array is never empty).
shipmanifest_entries() {
  printf '%s\n' ${SHIPMANIFEST_ENTRIES[@]+"${SHIPMANIFEST_ENTRIES[@]}"}
}

# shipmanifest_ship SRC_DIR — copy every shipped bin/lib entry from SRC_DIR
# into ./bin/lib of the target repo. Same-file guard: on a re-run SRC_DIR IS
# <repo>/bin, so cp same-file would fail (set -e aborts the run the banner
# promises is safe) — the -ef test makes it a no-op. Launcher entries are
# skipped: they are rendered by the launchers phase, not copied.
shipmanifest_ship() {
  local SRC_DIR="$1" f
  mkdir -p bin/lib
  for f in ${SHIPMANIFEST_ENTRIES[@]+"${SHIPMANIFEST_ENTRIES[@]}"}; do
    case "$f" in
      bin/lib/*) : ;;
      *) continue ;;
    esac
    [[ "$SRC_DIR/${f#bin/}" -ef "$f" ]] || cp "$SRC_DIR/${f#bin/}" "$f"
  done
}

# shipmanifest_present — rc 0 iff ANY manifest entry exists as a file in the
# current directory. The --clean confirm gate's question: is this repo a
# dirty install? (rc-only on purpose; the gate adds its own other signals.)
shipmanifest_present() {
  local f
  for f in ${SHIPMANIFEST_ENTRIES[@]+"${SHIPMANIFEST_ENTRIES[@]}"}; do
    if [[ -f $f ]]; then return 0; fi
  done
  return 1
}

# shipmanifest_verify — post-provision completeness: every entry must exist,
# or die per missing file (wording pinned by test/shippedmanifest.test.mjs;
# it is bin/init-repo.sh's bug, not the user's). Silence is the success
# signal — the run continues to the done banner.
shipmanifest_verify() {
  local f
  for f in ${SHIPMANIFEST_ENTRIES[@]+"${SHIPMANIFEST_ENTRIES[@]}"}; do
    if [[ ! -f $f ]]; then
      die "provisioning incomplete: $f missing after the run (bug in bin/init-repo.sh — please report)."
    fi
  done
}

# shipmanifest_remove — the --clean removal leg: remove every present entry
# and report it, then drop bin/lib if the removals emptied it (an emptied
# dir must not linger). Verbatim behavior of the init-repo.sh leg this
# replaces (#152 phase C1); wording pinned by test/shippedmanifest.test.mjs.
shipmanifest_remove() {
  local f
  for f in ${SHIPMANIFEST_ENTRIES[@]+"${SHIPMANIFEST_ENTRIES[@]}"}; do
    if [[ -f $f ]]; then
      rm -f "$f"
      case "$f" in
        bin/afk.sh|bin/tui.sh) info "removed $f (launcher — bin/init-repo.sh itself is kept)" ;;
        *)                     info "removed $f (launcher helper shipped by the installer)" ;;
      esac
    fi
  done
  rmdir bin/lib 2>/dev/null || true
}
