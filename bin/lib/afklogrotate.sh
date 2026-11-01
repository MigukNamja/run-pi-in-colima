# afklogrotate.sh — rotate the decorated AFK log at successful run end (#233).
#
# Owner: the AFK launcher's post-run moment (bin/afk.sh, right after the
# run-end report appends — console view: the filtered echo, #263; RC-gated). The
# finished run's transcript must never present itself as current: at success
# the log moves to a timestamped archive and a fresh one-line pointer takes
# its place, so a `tail -F` held between runs sees the pointer appear (the
# habit never re-points — #179's rationale stands) and the next launch starts
# against a clean log. The launch-time truncation stays untouched: it remains
# what cleans up after failed runs.
#
# Failure paths rotate NOTHING (#233 R4, the evidence-preservation stance):
# Ctrl-C/TERM (RC 130/143) and the failed-sync path exit before this module
# runs, keeping the run's content in the log; a refused preflight never
# reaches the header write, so the log keeps its post-run state either way.
#
# Naming + pruning (R2/R3): the archive name afk-<YYYYMMDD-HHMMSS>.log is a
# fixed-width timestamp, so pruning by NAME order is pruning by age; only the
# 10 most recent afk-*.log archives survive (AFKLOGROTATE_KEEP). On a
# same-second collision the module suffixes rather than clobbers
# (afk-<ts>-2.log, -3.log, …) — two runs rotating within one second is the
# accepted concurrent-runs mode. A suffixed name sorts just before the
# same-second base name, a harmless tie at the retention boundary (archives
# of the same second are the same age). The prune pattern is scoped to
# afk-*.log ONLY: afk.log (no dash), the runner's main-sandcastle-*.log
# files, titles.tsv and raw captures never match.
#
# Accepted consequence, documented in #233: while another run is live, its
# `tee -a` fd follows the inode across the rename (POSIX), so that run's
# subsequent output lands in the archive — the per-run main-*.log stays the
# authoritative per-run record, as the GLOSSARY already pins for concurrent
# runs. By the rotation point the launcher has stopped the #186 tail and
# drained both tee chains, so the launcher-side pointer write cannot
# interleave mid-line with child streams.
#
# Contract: functions RETURN, never exit (#174 seam consistency); die/info/
# warn are provided by the caller (bin/afk.sh defines them). Best-effort at
# the call site: afklogrotate_run never fails the launcher — the run's exit
# code must keep reflecting the run — while rotate/prune warn and return
# non-zero from their own entry points (afklogrotate_run swallows them).
# Offline-testable: test/afklogrotate.test.mjs.

AFKLOGROTATE_KEEP=10   # keep-last-10 retention (#233 R3)

# afklogrotate_rotate LOG
#   Moves the finished log LOG to $(dirname LOG)/afk-<ts>.log (collision-safe
#   suffix) and writes a fresh one-line LOG: the pointer. A missing or empty
#   LOG is a no-op (nothing to archive, no pointer noise). Prints the archive
#   path on stdout (nothing on a no-op). Warns and returns non-zero on
#   failure; the log is left holding the finished run's content.
afklogrotate_rotate() {
  local log="$1" dir ts target n
  [[ -f $log && -s $log ]] || return 0
  dir="$(dirname "$log")"
  ts="$(date +%Y%m%d-%H%M%S)"
  target="$dir/afk-$ts.log"
  n=1
  while [[ -e $target ]]; do
    n=$((n + 1))
    target="$dir/afk-$ts-$n.log"
  done
  mv -- "$log" "$target" \
    || { warn "afklogrotate: could not archive $log — it keeps the finished run's content (the next launch's truncation repairs it)"; return 1; }
  printf '%s\n' "◀ previous run archived to $(basename "$target") at $(date '+%Y-%m-%dT%H:%M:%S%z')" > "$log" \
    || { warn "afklogrotate: archived to $target but the pointer line failed — the next launch's truncation repairs the log"; return 1; }
  printf '%s\n' "$target"
  return 0
}

# afklogrotate_prune ARCHIVE_DIR [KEEP]
#   Keeps only the KEEP (default AFKLOGROTATE_KEEP = 10) most recent
#   afk-*.log archives in ARCHIVE_DIR, deleting older ones — name order is
#   age order (fixed-width timestamps; bash expands globs sorted). Never
#   touches anything the afk-*.log pattern does not match. Best-effort: a
#   delete failure warns and returns non-zero; the caller decides whether
#   that matters (afklogrotate_run: it never does — retention is a hygiene
#   duty, not a launch condition). No arrays, no mapfile: targets bash 3.2
#   (macOS stock) with the rest of bin/lib — two sorted glob passes (count,
#   then delete the first total−keep matches) replace an indexable list.
afklogrotate_prune() {
  local dir="$1" keep="${2:-$AFKLOGROTATE_KEEP}" f total=0 old=0
  for f in "$dir"/afk-*.log; do
    [[ -e $f ]] || continue   # no matches: the literal pattern, not a file
    total=$((total + 1))
  done
  if (( total <= keep )); then return 0; fi
  old=$((total - keep))
  for f in "$dir"/afk-*.log; do
    [[ -e $f ]] || continue
    if (( old <= 0 )); then break; fi
    rm -f -- "$f" \
      || { warn "afklogrotate: could not prune $f — retention may exceed $keep archives"; return 1; }
    old=$((old - 1))
  done
  return 0
}

# afklogrotate_run LOG — the launcher's one call site (#233): rotate, then
# prune. Never fails the launcher; rotation is observable without any
# console line — the pointer line appears in a held `tail -F`.
afklogrotate_run() {
  afklogrotate_rotate "$1" >/dev/null || true
  afklogrotate_prune "$(dirname "$1")" >/dev/null || true
  return 0
}
