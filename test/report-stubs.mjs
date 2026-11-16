/**
 * The fake tool binaries' bodies (#667 cleave): repowise's call log, init,
 * health and coverage-ingest behaviour, npm's suite/complexity behaviour
 * with optional V8 emission, the freshness probe file, and bashcov's table
 * shapes. Pure string builders — no imports, no verdicts.
 */


function repowiseStubLines() {
  return [
    'printf "%s\\n" "$*" >> "$(dirname "$0")/repowise-calls.txt"',
    'if [ "${1:-}" = "coverage" ]; then',
    '  if [ "${2:-}" = "add" ] && [ "$#" -ge 3 ]; then',
    '    ok=1',
    '    for p in "${@:3}"; do',
    '      case "$p" in */coverage/js-lcov.info|*/coverage/bashcov-lcov.info) [ -f "$p" ] || ok=0 ;; *) ok=0 ;; esac',
    '    done',
    '    if [ "$ok" -eq 1 ]; then',
    '      n="$(cat "$(dirname "$0")/add-count.txt" 2>/dev/null || printf 0)"',
    '      n=$((n + 1))',
    '      printf "%s\\n" "$n" > "$(dirname "$0")/add-count.txt"',
    '      if [ "${FAKE_COVERAGE_REFUSES_ONCE:-0}" = "1" ] && [ "$n" -eq 1 ]; then',
    '        printf "No index yet. Run repowise init once before adding coverage.\\n" >&2',
    '        exit 1',
    '      fi',
    '      exit "${FAKE_COVERAGE_RC:-0}"',
    '    fi',
    '  fi',
    '  printf "coverage add refused argv (%s): only existing coverage/js-lcov.info and coverage/bashcov-lcov.info paths, nothing else\\n" "$*" >&2',
    '  exit 64',
    "fi",
    'if [ "${1:-}" = "init" ]; then',
    '  exit "${FAKE_INIT_RC:-0}"',
    "fi",
    'if [ "${1:-}" = "health" ] && [ "${2:-}" = "check" ]; then',
    '  printf "%s\\n" "# gate — ${3:-}"',
    '  exit "${FAKE_GATE_RC:-0}"',
    "fi",
    'if [ "${1:-}" = "health" ]; then',
    '  if [ -f "$(dirname "$0")/health.json" ]; then',
    '    cat "$(dirname "$0")/health.json"',
    '  else',
    '    printf "%s\\n" "# scores ${2:-}"',
    '  fi',
    '  exit "${FAKE_HEALTH_RC:-0}"',
    "fi",
    "exit 0",
  ];
}

function v8EmitLines(enabled) {
  return enabled
    ? [
        'if [ -n "${NODE_V8_COVERAGE:-}" ] && [ -f "$PWD/afk-run/src/afkqueue.mjs" ]; then',
        '  f="$PWD/afk-run/src/afkqueue.mjs"',
        '  sz=$(wc -c <"$f")',
        '  mkdir -p "$NODE_V8_COVERAGE"',
        '  printf \'{"result":[{"url":"file://%s","functions":[{"functionName":"","ranges":[{"startOffset":0,"endOffset":%s,"count":1}],"isBlockCoverage":false}]}]}\' "$f" "$sz" >"$NODE_V8_COVERAGE/coverage-fixture.json"',
        "fi",
      ]
    : [];
}

function npmStubLines(v8emit) {
  return [
    'case "${1:-}" in',
    '  run) printf "%s\\n" "complexity ok"; exit "${FAKE_COMPLEXITY_RC:-0}" ;;',
    "  test)",
    '    probe="$(dirname "$0")/skip-probe.test.mjs"',
    '    if [ -f "$probe" ]; then',
    '      printf "%s\\n" "$*" > "$(dirname "$0")/npm-args.txt"',
    '      printf "%s\\n" "${NODE_OPTIONS-}" > "$(dirname "$0")/node-options.txt"',
    '      pat=""',
    '      for a in "$@"; do',
    '        case "$a" in --test-skip-pattern=*) pat="${a#--test-skip-pattern=}" ;; esac',
    '      done',
    '      unset NODE_TEST_CONTEXT',
    '      if [ -n "$pat" ]; then',
    '        node --test --test-reporter=tap "--test-skip-pattern=$pat" "$probe"',
    '      else',
    '        node --test --test-reporter=tap "$probe"',
    '      fi',
    '      rc=$?',
    ...v8emit,
    '      exit $rc',
    '    fi',
    ...v8emit,
    '    printf "%s\\n" "# tests 3" "# pass 3" "# fail 0" "# skipped 0"',
    '    exit "${FAKE_SUITE_RC:-0}"',
    "    ;;",
    "esac",
    "exit 0",
  ];
}

function skipProbeSource() {
  return [
    'import { test } from "node:test";',
    'test("probe pin tracks the live copy (freshness)", () => {});',
    'test("probe pin tracks the live copy", () => {});',
    "",
  ].join("\n");
}

function bashcovStubLines(withTable) {
  return [
    'printf "%s\\n" "$*" > "$(dirname "$0")/bashcov-args.txt"',
    'out=""',
    'while [ "$#" -gt 0 ]; do',
    '  case "$1" in',
    '    --out) out="$2"; shift ;;',
    "    --) shift; break ;;",
    "  esac",
    "  shift",
    "done",
    'mkdir -p "$out/lines"',
    ...(withTable
      ? ['printf "%s\\n" "TOTAL 3/4 75.0%" >"$out/summary.txt"', 'printf "%s\\n" "1" >"$out/lines/bin_report.sh.lines"', 'printf "SF:bin/report.sh\\nDA:1,1\\nLF:1\\nLH:1\\nend_of_record\\n" >"$out/bashcov-lcov.info"']
      : []),
    '"$@"',
  ];
}
export { bashcovStubLines, npmStubLines, repowiseStubLines, skipProbeSource, v8EmitLines };
