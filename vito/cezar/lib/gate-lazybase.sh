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
    gate_finding "new failing tests since the baseline: $(printf '%s' "$blamed" | tr '\n' ';')" || true
    printf '%s\n' "$blamed"
    return 1
  fi
}
