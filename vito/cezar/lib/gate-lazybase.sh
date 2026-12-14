#!/usr/bin/env bash

capture_complete() {
  grep -aqE '^# tests [0-9]+$' "$1" && grep -aqE '^# cancelled 0$' "$1"
}

confirm_failures() {
  local rc=0 persistent
  persistent="$(titles "$1")"
  [ "${#CAP_GLOBS[@]}" -gt 0 ] || { printf '%s\n' "$persistent"; return 0; }
  gate_suite_env CI=true node .github/scripts/suite-guard.mjs "${CAP_GLOBS[@]}" > tmp/retry-out.txt 2>&1 || rc=$?
  if [ "$rc" -eq 0 ]; then
    return 0
  fi
  capture_complete tmp/retry-out.txt || { printf '%s\n' "$persistent"; return 0; }
  comm -12 <(printf '%s\n' "$persistent") <(titles tmp/retry-out.txt)
}

lazy_baseline() {
  local fb rc=0
  fb="$(gate_tmp)/forkbase"
  rm -rf "$fb"
  git worktree add --detach "$fb" "$(fork_point)" > /dev/null 2>&1 || gate_die 2 "cezar-gate: cannot check out the fork point $(fork_point) for the lazy baseline"
  [ -d node_modules ] && ln -s "$PWD/node_modules" "$fb/node_modules"
  mkdir -p "$fb/tmp"
  (cd "$fb" && env -u CEZAR_GATE_TMP -u CEZAR_GATE_TMP_RESOLVED CEZAR_ROOT="$fb" bash "$SCRIPT_DIR/cezar-gate.sh" suite-baseline) > tmp/lazy-baseline-out.txt 2>&1 || rc=$?
  [ "$rc" -ne 0 ] || cp "$fb/tmp/suite-baseline.txt" tmp/suite-baseline.txt
  git worktree remove --force "$fb" > /dev/null 2>&1 || rm -rf "$fb"
  [ "$rc" -eq 0 ] || { tail -n 40 tmp/lazy-baseline-out.txt; gate_die 2 "cezar-gate: the lazy fork-point baseline run failed (exit $rc)"; }
}

new_failures() {
  local suspects blamed
  suspects="$(confirm_failures "$1")"
  [ -n "$suspects" ] || { echo "failing tests passed on the confirmation re-run; treated as flaky, not blamed on the change"; return 0; }
  [ -f tmp/suite-baseline.txt ] || lazy_baseline
  blamed="$(comm -23 <(printf '%s\n' "$suspects") <(titles tmp/suite-baseline.txt))"
  if [ -n "$blamed" ]; then
    local reported=0
    gate_finding "new failing tests since the baseline: $(printf '%s' "$blamed" | tr '\n' ';')" || reported=$?
    [ "$reported" = 1 ] || { echo "lazy-base: the blamed tests were not recorded as a finding" >&2; return 1; }
    printf '%s\n' "$blamed"
    return 1
  fi
}

solo_attribute() {
  awk '
    /^# Subtest: .*\.test\.[cm]?js/ { cur = $0; sub(/^# Subtest: /, "", cur); next }
    /^ *not ok / {
      f = cur
      if (match($0, /[^ ]+\.test\.[cm]?js/)) f = substr($0, RSTART, RLENGTH)
      printf "%s\t%s\n", (f == "" ? "-" : f), $0
    }
    /^(not )?ok / { cur = "" }
  ' "$1"
}

solo_passes() {
  local d rc=0
  d="$(mktemp -d "$(gate_tmp)/solo.XXXXXX")"
  slot_acquire > /dev/null
  gate_suite_env TMPDIR="$d" CI=true node .github/scripts/suite-guard.mjs "$1" > "$d/out.txt" 2>&1 || rc=$?
  [ "$rc" -eq 0 ] && capture_complete "$d/out.txt"
  rc=$?
  rm -rf "$d"
  return "$rc"
}

flaky_ledger() {
  [ -n "${CEZAR_FLAKY_LEDGER:-}" ] && { printf '%s\n' "$CEZAR_FLAKY_LEDGER"; return 0; }
  [ -n "${CEZ_WORKTREE:-}" ] && [ -d "$CEZ_WORKTREE/../.." ] && { printf '%s\n' "$CEZ_WORKTREE/../../flaky-ledger.ndjson"; return 0; }
  printf '%s\n' tmp/flaky-ledger.ndjson
}

flaky_record() {
  local test="$1" step="$2" l1 l5 l15 psi ledger
  read -r l1 l5 l15 _ < "${CEZAR_LOADAVG_FILE:-/proc/loadavg}" 2>/dev/null || { l1=0; l5=0; l15=0; }
  psi="$(load_psi_avg10)" || psi=null
  ledger="$(flaky_ledger)"
  mkdir -p tmp "$(dirname "$ledger")" 2>/dev/null || echo "flaky: could not make room for the ledger at $ledger" >&2
  printf '{"type":"flaky-test","test":"%s","runId":"%s","step":"%s","loadavg":[%s,%s,%s],"psiSomeAvg10":%s,"ts":"%s"}\n' "$test" "${CEZ_RUN_ID:-}" "$step" "$l1" "$l5" "$l15" "$psi" "$(date -u +%Y-%m-%dT%H:%M:%S.000Z)" >> "$ledger" 2>/dev/null || echo "flaky: the ledger row for $test could not be appended to $ledger" >&2
  printf '%s\n' "flaky: $test failed in $step but passes alone; not counted (ledger $ledger)"
}

solo_confirm() {
  local step="$1" tap="$2" out="$3" f line flaky=$'\n' real=$'\n'
  : > "$out"
  while IFS=$'\t' read -r f line; do
    if [ "$f" = - ] || [ ! -f "$f" ]; then printf '%s\n' "$line" >> "$out"; continue; fi
    case "$flaky$real" in
      *$'\n'"$f"$'\n'*) ;;
      *) if solo_passes "$f"; then flaky="$flaky$f"$'\n'; flaky_record "$f" "$step"; else real="$real$f"$'\n'; fi ;;
    esac
    case "$flaky" in *$'\n'"$f"$'\n'*) ;; *) printf '%s\n' "$line" >> "$out" ;; esac
  done < <(solo_attribute "$tap")
}
