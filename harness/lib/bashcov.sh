#!/usr/bin/env bash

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

mkdir -p "$OUT" || die "cannot create --out directory: $OUT"
OUT="$(cd "$OUT" && pwd)" || die "cannot resolve --out to an absolute path: $OUT"

source "$ROOT/harness/lib/bashcov-select.sh"

CANDIDATES=("${BASHCOV_BASH:-}" /bin/bash /usr/bin/bash /usr/local/bin/bash /opt/homebrew/bin/bash)
REAL_BASH="$(bashcov_select_bash ${CANDIDATES[@]+"${CANDIDATES[@]}"})" || REAL_BASH=""
[[ -n "$REAL_BASH" ]] || REAL_BASH="$(bashcov_first_bash ${CANDIDATES[@]+"${CANDIDATES[@]}"})" || REAL_BASH=""
[[ -n "$REAL_BASH" ]] || die "no real bash found (/bin/bash, /usr/bin/bash, /usr/local/bin/bash, /opt/homebrew/bin/bash)"

TRACE_DIR="$OUT/trace"
LINES_DIR="$OUT/lines"
SUMMARY="$OUT/summary.txt"
LCOV="$OUT/bashcov-lcov.info"
rm -rf "$TRACE_DIR" "$LINES_DIR"
rm -f "$LCOV"
mkdir -p "$TRACE_DIR" "$LINES_DIR" "$OUT"

TRACERC="$OUT/tracerc"
cat >"$TRACERC" <<TRACERC_EOF
# bashcov tracerc — sourced via BASH_ENV by every non-interactive bash.
# bash < 4.2 has no BASH_XTRACEFD: tracing would pollute stderr and break the
# suite's stderr assertions — stay silent (an untraced run) instead.
# BASH_ENV sources this file, so the return below is the whole guard.
case "\${BASH_VERSINFO[0]:-0}.\${BASH_VERSINFO[1]:-0}" in
  [01].*|2.*|3.*|4.[01]) return 0 ;;
esac
# NOTE: the unsubscripted ${BASH_SOURCE} (element 0) is the form that expands
# correctly in PS4 — the ${BASH_SOURCE[0]} subscript form double-emits the
# marker byte on sourced lines (bash quirk, found by hexdump on first run).
PS4=\$'\\x01\${BASH_SOURCE:-}\\x02\${LINENO:-0}\\x03\$\$\\x04 '
exec 9>>"\$BASHCOV_TRACE_DIR/trace.\$\$.log"
BASH_XTRACEFD=9
set -x
TRACERC_EOF

SHIM_DIR="$OUT/shim"
rm -rf "$SHIM_DIR"
mkdir -p "$SHIM_DIR"
{
  printf '#!%s\n' "$REAL_BASH"
  printf '# bashcov shim (#194): exec the real bash; BASH_ENV/BASHCOV_TRACE_DIR\n'
  printf '# are inherited, so every bash this PATH resolves to is traced.\n'
  printf 'printf '"'"'%%s\\n'"'"' "$*" >>"$BASHCOV_TRACE_DIR/invocations.log"\n'
  printf 'exec %q "$@"\n' "$REAL_BASH"
} >"$SHIM_DIR/bash"
chmod +x "$SHIM_DIR/bash"

env PATH="$SHIM_DIR:$PATH" BASHCOV_TRACE_DIR="$TRACE_DIR" BASH_ENV="$TRACERC" "$@"
STATUS=$?

EXEC_PAIRS="$TRACE_DIR/pairs.tmp"
: >"$EXEC_PAIRS"
for f in "$TRACE_DIR"/trace.*.log; do
  [[ -f "$f" ]] || continue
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

NORM_PAIRS="$TRACE_DIR/normpairs.tmp"
: >"$NORM_PAIRS"
while IFS= read -r pair; do
  file="${pair%%$'\x02'*}"; line="${pair##*$'\x02'}"
  case "$file" in
    /*) ;;
    *)  file="$ROOT/$file" ;;
  esac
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

# not a continuation line (a logical command traces once, at its start line —
# which IS counted there). Multi-line quoted strings still count as
# candidates but cannot trace, so per-file percentages are a LOWER BOUND on
# executed candidate lines.
FILES_WITH_HITS="$TRACE_DIR/files.tmp"
cut -f1 "$NORM_PAIRS" | sort -u >"$FILES_WITH_HITS"

# Every bin/ bash file is measured, including zero-hit ones (0% is signal).
find "$ROOT/bin" -name '*.sh' -type f | sed "s|^$ROOT/||" | sort >"$TRACE_DIR/allbin.tmp"
sort -u "$FILES_WITH_HITS" "$TRACE_DIR/allbin.tmp" -o "$TRACE_DIR/measured.tmp"

TRACER_BLIND_FILES="bin/afk-doctor.sh"

TABLE="$TRACE_DIR/table.tmp"
: >"$TABLE"
TOTAL_COV=0; TOTAL_ALL=0
while IFS= read -r rel; do
  cov="$(awk -v F="$rel" '
    $1 == F { covered[$2] = 1 } END { n = 0; for (l in covered) n++; print n }
  ' "$NORM_PAIRS")"
  CAND="$TRACE_DIR/cand.tmp"
  HITS="$TRACE_DIR/hits.tmp"
  awk -v Q="'" '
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
        if (s != d && s != d";") { inhd = 1; hdend = d; next }
      }
      if (prevcont) { prevcont = (line ~ /\\$/); next }
      prevcont = (line ~ /\\$/)
      print NR
    }
  ' "$ROOT/$rel" | sort -n >"$CAND"
  all="$(awk 'END { print NR }' "$CAND")"
  lcov_all="$all"
  pct="0.0"
  if [[ "$all" -gt 0 ]]; then
    # heredoc-opening lines execute but are not counted as candidates — cap
    # covered at total so the percentage can never exceed 100
    [[ "$cov" -gt "$all" ]] && all=$cov
    pct="$(awk -v c="$cov" -v t="$all" 'BEGIN { printf "%.1f", 100 * c / t }')"
  fi
  case " $TRACER_BLIND_FILES " in *" $rel "*) mark=" *" ;; *) mark="" ;; esac
  printf '%-46s %6s/%-5s %6s%%%s\n' "$rel" "$cov" "$all" "$pct" "$mark" >>"$TABLE"
  # executed-line sets, for diffing/debugging (artifact alongside the table)
  relsafe="${rel//\//_}"
  awk -v F="$rel" '$1 == F { print $2 }' "$NORM_PAIRS" | sort -n >"$LINES_DIR/$relsafe.lines"
  if [[ "$all" -gt 0 ]]; then
    awk -v F="$rel" '$1 == F { print $2 }' "$NORM_PAIRS" | sort -nu >"$HITS"
    {
      printf 'SF:%s\n' "$rel"
      awk 'NR==FNR { cands[++n] = $1; next } { h[$1] = 1 } END { for (i = 1; i <= n; i++) { hit = (cands[i] in h) ? 1 : 0; if (hit) lh++; printf "DA:%d,%d\n", cands[i], hit } printf "LH:%d\n", lh + 0 }' "$CAND" "$HITS"
      printf 'LF:%s\n' "$lcov_all"
      printf 'end_of_record\n'
    } >>"$LCOV"
  fi
  TOTAL_COV=$((TOTAL_COV + cov)); TOTAL_ALL=$((TOTAL_ALL + all))
done <"$TRACE_DIR/measured.tmp"

sort "$TABLE" -o "$TABLE"
TP="100.0"
[[ "$TOTAL_ALL" -gt 0 ]] && TP="$(awk -v c="$TOTAL_COV" -v t="$TOTAL_ALL" 'BEGIN { printf "%.1f", 100 * c / t }')"
{
  printf 'bashcov — bash line coverage (#194, vendored xtrace tracer)\n'
  printf 'percentages are a lower bound on executed candidate lines (multi-line\n'
  printf 'strings cannot trace); the per-module answers are the coverage map\n'
  printf '(guards/libcoveragemap.test.mjs), not this table.\n'
  printf 'suite exit status: %s\n' "$STATUS"
  printf 'lcov written: %s (SF paths are repo-relative; candidates only — the\n'
  printf 'same candidate model as the table, so LF is the table total)\n\n' "${LCOV#"$OUT"/}"
  printf '%-46s %13s %8s\n' 'file' 'covered/total' 'pct'
  cat "$TABLE"
  printf '%-46s %6s/%-5s %6s%%\n' 'TOTAL' "$TOTAL_COV" "$TOTAL_ALL" "$TP"
  printf '%s\n' '* tracer-blind set — these tests spawn bash in a way the tracer does not reliably observe; the 0% is measured signal, not missing tests — the per-module why is the coverage map (guards/libcoveragemap.test.mjs)'
} >"$SUMMARY"
cat "$SUMMARY"

exit "$STATUS"
