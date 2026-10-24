#!/usr/bin/env bash
#
# bashcov.sh — vendored bash line-coverage tracer (#194). Runs a command
# (normally the offline suite) with every non-interactive bash transparently
# xtrace-traced into per-PID trace logs, then aggregates per-file line
# coverage. Zero downloads, zero new binaries: the only mechanism is BASH_ENV
# (sourced by every non-interactive bash) + BASH_XTRACEFD (trace output
# redirected to a private file descriptor, so the traced processes' stderr —
# and therefore every observable behaviour the suite asserts on — is
# byte-identical to an untraced run).
#
#   bash test/lib/bashcov.sh [--out DIR] -- COMMAND [ARGS...]
#
# How it works:
#   1. a PATH-shim `bash` execs the real bash unchanged; BASH_ENV points at a
#      generated tracerc that turns on `set -x` with a control-character PS4
#      ("\x01 FILE \x02 LINENO \x03 PID \x04 command…") into fd 9 — the dash
#      guards (${BASH_SOURCE-}) are required: unguarded expansion dies under
#      `set -u` in `bash -c` bodies, where BASH_SOURCE is genuinely unset;
#   2. every trace line therefore names its own source file and line — no
#      PID→file side table, and functions report the file they are defined
#      in (BASH_SOURCE at trace time; sourced-file lines double-emit the
#      prefix — the aggregator parses backward from the terminator);
#   3. aggregation parses the marker bytes, keeps only files under bin/,
#      and diffs executed lines against "candidate" lines (see the metric
#      note in the summary header).
#
# Coverage requires bash >= 4.2 (BASH_XTRACEFD). On older bash (macOS stock
# 3.2) the tracerc stays completely silent — an untraced run — and this
# script exits 3 after a green command rather than reporting a silent 0%.
# The metric is a LOWER BOUND on executed candidate lines (see header note
# in the summary); the authoritative per-module coverage answers are the
# named tests in test/libcoveragemap.test.mjs — this tool measures, that map
# records.
#
# Exit status: the command's status if it failed; 3 if the command passed
# but zero trace data was captured; otherwise 0. A failing command is never
# reported as a green coverage run.

set -u

die() { printf '%s\n' "bashcov: $*" >&2; exit 2; }

OUT="coverage"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --out) [[ $# -ge 2 ]] || die "--out needs a value"; OUT="$2"; shift 2 ;;
    --) shift; break ;;
    *) die "unknown argument: $1 (usage: bashcov.sh [--out DIR] -- COMMAND...)" ;;
  esac
done
[[ $# -ge 1 ]] || die "no command to run (usage: bashcov.sh [--out DIR] -- COMMAND...)"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

# The real bash: the shim must exec an absolute bash, never a PATH lookup
# (that would recurse into the shim itself).
REAL_BASH=""
for cand in /bin/bash /usr/bin/bash /usr/local/bin/bash /opt/homebrew/bin/bash; do
  if [[ -x "$cand" ]]; then REAL_BASH="$cand"; break; fi
done
[[ -n "$REAL_BASH" ]] || die "no real bash found (/bin/bash, /usr/bin/bash, /usr/local/bin/bash, /opt/homebrew/bin/bash)"

TRACE_DIR="$OUT/trace"
LINES_DIR="$OUT/lines"
SUMMARY="$OUT/summary.txt"
rm -rf "$TRACE_DIR" "$LINES_DIR"
mkdir -p "$TRACE_DIR" "$LINES_DIR" "$OUT"

# --- the tracerc: sourced by EVERY non-interactive bash (BASH_ENV), before
# --- any script or -c command. Definitions only; must be safe under `set -u`
# --- (command-line options are already in effect when startup files run) and
# --- must change nothing the traced code could observe: the only global it
# --- sets is the trace fd, and xtrace output goes there, not to stderr.
TRACERC="$OUT/tracerc"
cat >"$TRACERC" <<TRACERC_EOF
# bashcov tracerc — sourced via BASH_ENV by every non-interactive bash.
# bash < 4.2 has no BASH_XTRACEFD: tracing would pollute stderr and break the
# suite's stderr assertions — stay silent (an untraced run) instead.
case "\${BASH_VERSINFO[0]:-0}.\${BASH_VERSINFO[1]:-0}" in
  [01].*|2.*|3.*|4.[01]) return 0 2>/dev/null || exit 0 ;;
esac
# NOTE: the unsubscripted ${BASH_SOURCE} (element 0) is the form that expands
# correctly in PS4 — the ${BASH_SOURCE[0]} subscript form double-emits the
# marker byte on sourced lines (bash quirk, found by hexdump on first run).
PS4=\$'\\x01\${BASH_SOURCE:-}\\x02\${LINENO:-0}\\x03\$\$\\x04 '
exec 9>>"\$BASHCOV_TRACE_DIR/trace.\$\$.log"
BASH_XTRACEFD=9
set -x
TRACERC_EOF

# --- the bash PATH-shim: logs the invocation and execs the real bash. The
# --- shim itself is also a non-interactive bash, so it traces too (its
# --- BASH_SOURCE[0] is the shim path — filtered out at aggregation).
SHIM_DIR="$OUT/shim"
rm -rf "$SHIM_DIR"
mkdir -p "$SHIM_DIR"
{
  # shebang = ABSOLUTE real bash: `#!/usr/bin/env bash` would re-resolve
  # through this very shim (PATH order) and loop until E2BIG.
  printf '#!%s\n' "$REAL_BASH"
  printf '# bashcov shim (#194): exec the real bash; BASH_ENV/BASHCOV_TRACE_DIR\n'
  printf '# are inherited, so every bash this PATH resolves to is traced.\n'
  printf 'printf '"'"'%%s\\n'"'"' "$*" >>"$BASHCOV_TRACE_DIR/invocations.log"\n'
  printf 'exec %q "$@"\n' "$REAL_BASH"
} >"$SHIM_DIR/bash"
chmod +x "$SHIM_DIR/bash"

# --- run the command under the tracer ---------------------------------------
env PATH="$SHIM_DIR:$PATH" BASHCOV_TRACE_DIR="$TRACE_DIR" BASH_ENV="$TRACERC" "$@"
STATUS=$?

# --- aggregate ---------------------------------------------------------------
# The awk pass collects FILE\x02LINE pairs from every trace log (marker bytes
# make the prefix unambiguous — command text can contain anything else).
EXEC_PAIRS="$TRACE_DIR/pairs.tmp"
: >"$EXEC_PAIRS"
for f in "$TRACE_DIR"/trace.*.log; do
  [[ -f "$f" ]] || continue
  # Parse BACKWARD from \x04 (the prefix terminator): a sourced-file line
  # carries the outer context's prefix collapsed to its first marker byte
  # ("\x01\x01file\x02line\x03pid\x04 cmd" — bash double-emits PS4 there;
  # found by hexdump on the first run), so the file must be taken between
  # the LAST \x01 and the LAST \x02 before the LAST \x03, anchored at the
  # LAST \x04. Handles any source-nesting depth.
  awk '
    /\x04/ {
      e = index($0, "\x04")
      k = 0; for (p = e - 1; p > 0; p--) if (substr($0, p, 1) == "\x03") { k = p; break }
      j = 0; for (p = k - 1; p > 0; p--) if (substr($0, p, 1) == "\x02") { j = p; break }
      i = 0; for (p = j - 1; p > 0; p--) if (substr($0, p, 1) == "\x01") { i = p; break }
      if (i == 0 || j <= i || k <= j || e <= k) next
      file = substr($0, i + 1, j - i - 1)
      line = substr($0, j + 1, k - j - 1) + 0
      if (file == "" || line <= 0) next
      print file "\x02" line
    }
  ' "$f" >>"$EXEC_PAIRS"
done

# Normalize paths to repo-relative, keep only the measured surface (bin/),
# and emit one "relpath<tab>line" stream. Relative paths resolve against the
# repo root (node spawns the suite from there); anything that is not an
# existing regular file under bin/ is not the measured surface.
NORM_PAIRS="$TRACE_DIR/normpairs.tmp"
: >"$NORM_PAIRS"
while IFS= read -r pair; do
  file="${pair%%$'\x02'*}"; line="${pair##*$'\x02'}"
  case "$file" in
    /*) ;;
    *)  file="$ROOT/$file" ;;
  esac
  # lexical cleanup for /./ and // (cheap; symlinked prefixes fall back below)
  while [[ "$file" == */./* || "$file" == //* ]]; do
    file="${file//\/.\//\/}"; file="${file//\/\//\/}"
  done
  case "$file" in
    "$ROOT"/bin/*) file="${file#"$ROOT"/}" ;;
    *) continue ;;
  esac
  [[ -f "$ROOT/$file" ]] || continue
  printf '%s\t%s\n' "$file" "$line"
done <"$EXEC_PAIRS" | sort -u >"$NORM_PAIRS"

if [[ ! -s "$NORM_PAIRS" ]]; then
  if [[ "$STATUS" -ne 0 ]]; then
    printf '%s\n' "bashcov: no trace data captured (and the command exited $STATUS)" >&2
    exit "$STATUS"
  fi
  printf '%s\n' "bashcov: no trace data captured — coverage needs bash >= 4.2 (BASH_XTRACEFD) and at least one bash spawn; the command itself passed." >&2
  exit 3
fi

# --- candidate-line metric ----------------------------------------------------
# A candidate is a line that could execute and is representable in bash's
# trace model: not blank, not comment-only, not a bare block token (fi/done/
# else/then/do/esac/{/}/;; — these never trace as their own lines), not a
# bare case label, not heredoc content (a <<EOF body is data, never traced),
# not a continuation line (a logical command traces once, at its start line —
# which IS counted there). Multi-line quoted strings still count as
# candidates but cannot trace, so per-file percentages are a LOWER BOUND on
# executed candidate lines.
FILES_WITH_HITS="$TRACE_DIR/files.tmp"
cut -f1 "$NORM_PAIRS" | sort -u >"$FILES_WITH_HITS"

# Every bin/ bash file is measured, including zero-hit ones (0% is signal).
find "$ROOT/bin" -name '*.sh' -type f | sed "s|^$ROOT/||" | sort >"$TRACE_DIR/allbin.tmp"
sort -u "$FILES_WITH_HITS" "$TRACE_DIR/allbin.tmp" -o "$TRACE_DIR/measured.tmp"

TABLE="$TRACE_DIR/table.tmp"
: >"$TABLE"
TOTAL_COV=0; TOTAL_ALL=0
while IFS= read -r rel; do
  cov="$(awk -v F="$rel" '
    $1 == F { covered[$2] = 1 } END { n = 0; for (l in covered) n++; print n }
  ' "$NORM_PAIRS")"
  all="$(awk -v F="$rel" -v Q="'" '
    # heredoc body delimiter for the <<WORD that opens on this line
    function hd_delim(s,   p, rest, ch, closeq, d) {
      p = index(s, "<<")
      if (p == 0) return ""
      rest = substr(s, p + 2)
      sub(/^-/, "", rest); sub(/^[[:space:]]+/, "", rest)
      ch = substr(rest, 1, 1)
      if (ch == "\"" || ch == Q) {
        closeq = index(substr(rest, 2), ch)
        if (closeq == 0) return ""
        d = substr(rest, 2, closeq - 1)
      } else {
        if (rest !~ /^[A-Za-z_]/) return ""
        d = rest; sub(/[^A-Za-z0-9_].*$/, "", d)
      }
      return d
    }
    { line = $0; sub(/\r$/, "", line)
      s = line; sub(/^[[:space:]]+/, "", s)
      if (s == "") next
      if (s ~ /^#/) next
      if (s ~ /^(fi|done|else|then|do|esac|\}|\{|;;|\)|\(|\]\))$/) next
      if (s ~ /^[A-Za-z_*.?@\[\]-]+\)$/) next
      if (inhd) {
        if (s == hdend || s == hdend";") { inhd = 0 }
        next
      }
      d = hd_delim(s)
      if (d != "") {
        # the body starts after this line unless the delimiter terminates it
        if (s != d && s != d";") { inhd = 1; hdend = d; next }
      }
      if (prevcont) { prevcont = (line ~ /\\$/); next }
      prevcont = (line ~ /\\$/)
      total++
    }
    END { print total + 0 }
  ' "$ROOT/$rel")"
  pct="0.0"
  if [[ "$all" -gt 0 ]]; then
    # heredoc-opening lines execute but are not counted as candidates — cap
    # covered at total so the percentage can never exceed 100
    [[ "$cov" -gt "$all" ]] && all=$cov
    pct="$(awk -v c="$cov" -v t="$all" 'BEGIN { printf "%.1f", 100 * c / t }')"
  fi
  printf '%-46s %6s/%-5s %6s%%\n' "$rel" "$cov" "$all" "$pct" >>"$TABLE"
  # executed-line sets, for diffing/debugging (artifact alongside the table)
  relsafe="${rel//\//_}"
  awk -v F="$rel" '$1 == F { print $2 }' "$NORM_PAIRS" | sort -n >"$LINES_DIR/$relsafe.lines"
  TOTAL_COV=$((TOTAL_COV + cov)); TOTAL_ALL=$((TOTAL_ALL + all))
done <"$TRACE_DIR/measured.tmp"

sort "$TABLE" -o "$TABLE"
TP="100.0"
[[ "$TOTAL_ALL" -gt 0 ]] && TP="$(awk -v c="$TOTAL_COV" -v t="$TOTAL_ALL" 'BEGIN { printf "%.1f", 100 * c / t }')"
{
  printf 'bashcov — bash line coverage (#194, vendored xtrace tracer)\n'
  printf 'percentages are a lower bound on executed candidate lines (multi-line\n'
  printf 'strings cannot trace); the per-module answers are the coverage map\n'
  printf '(test/libcoveragemap.test.mjs), not this table.\n'
  printf 'suite exit status: %s\n\n' "$STATUS"
  printf '%-46s %13s %8s\n' 'file' 'covered/total' 'pct'
  cat "$TABLE"
  printf '%-46s %6s/%-5s %6s%%\n' 'TOTAL' "$TOTAL_COV" "$TOTAL_ALL" "$TP"
} >"$SUMMARY"
cat "$SUMMARY"

exit "$STATUS"
