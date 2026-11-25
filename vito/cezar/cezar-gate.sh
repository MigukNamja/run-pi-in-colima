#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.."

usage() {
  printf '%s\n' "usage: bash vito/cezar/cezar-gate.sh scoped|wholetree|coverage-capture|coverage-score" >&2
  exit 2
}

trusted_src() {
  if [ -d tmp/trusted/afk-run/src ]; then
    printf '%s\n' tmp/trusted/afk-run/src
  else
    printf '%s\n' afk-run/src
  fi
}

fork_point() {
  [ -s tmp/fork.sha ] || { printf '%s\n' "cezar-gate: tmp/fork.sha is missing; the deps check writes it" >&2; exit 2; }
  cat tmp/fork.sha
}

scoped() {
  local base args=() step
  base="$(fork_point)"
  while IFS= read -r step; do
    [ "$step" = runpath ] || args+=(--only "$step")
  done < <(bash .github/scripts/verify-local.sh --list | awk '{print $1}')
  [ "${#args[@]}" -gt 0 ] || { printf '%s\n' "cezar-gate: verify-local.sh --list named no steps" >&2; exit 2; }
  VERIFY_BASE="$base" VERIFY_HEAD=HEAD bash .github/scripts/verify-local.sh "${args[@]}"
  local gate
  gate="$(node -p 'JSON.parse(require("fs").readFileSync("package.json","utf8")).scripts.gate.replace(/ --only runpath\b/g,"").replace(/^bash /,"")')"
  VERIFY_BASE="$base" VERIFY_HEAD=HEAD bash $gate
}

titles() {
  grep -aE '^ *not ok ' "$1" | sed -E 's/^ *not ok [0-9]+ - //' | sort -u
}

new_failures() {
  [ -f tmp/suite-baseline.txt ] || { printf '%s\n' "cezar-gate: tmp/suite-baseline.txt is missing; the baseline check writes it" >&2; exit 2; }
  local fresh
  fresh="$(comm -23 <(titles "$1") <(titles tmp/suite-baseline.txt))"
  if [ -n "$fresh" ]; then
    printf '%s\n' "new failing tests since the baseline:" "$fresh"
    return 1
  fi
}

wholetree() {
  local rc=0
  CI=true npm run verify -- --all --strict > tmp/wholetree-out.txt 2>&1 || rc=$?
  tail -n 60 tmp/wholetree-out.txt
  [ "$rc" -ne 0 ] || return 0
  if grep -aE '^ *FAIL ' tmp/wholetree-out.txt | grep -avqE '^ *FAIL suite\b'; then
    printf '%s\n' "a non-suite step failed"
    return 1
  fi
  [ -n "$(titles tmp/wholetree-out.txt)" ] || { printf '%s\n' "failed with no failing test titles"; return 1; }
  new_failures tmp/wholetree-out.txt
}

coverage_capture() {
  local src globs=() g
  src="$(trusted_src)"
  while IFS= read -r g; do
    globs+=("$g")
  done < <(node --input-type=module -e 'import { COVERAGE_CAPTURE_GLOBS as g } from "./'"$src"'/afksync/afksync-suitecfg.mjs"; console.log(g.join("\n"))')
  [ "${#globs[@]}" -gt 0 ] || { printf '%s\n' "cezar-gate: no suite globs read from $src" >&2; exit 2; }
  rm -rf coverage
  mkdir -p coverage/v8
  local rc=0
  NODE_V8_COVERAGE=coverage/v8 node .github/scripts/suite-guard.mjs "${globs[@]}" > tmp/capture-out.txt 2>&1 || rc=$?
  tail -n 20 tmp/capture-out.txt
  if [ "$rc" -ne 0 ]; then
    [ -n "$(titles tmp/capture-out.txt)" ] || { printf '%s\n' "capture failed with no failing test titles"; exit 1; }
    new_failures tmp/capture-out.txt || exit 1
  fi
  node --max-old-space-size=8192 harness/lib/v8tolcov.mjs --v8 coverage/v8 --out coverage --min-files 40 --strict
  [ -s coverage/js-lcov.info ] || { printf '%s\n' "cezar-gate: capture exited 0 but wrote no coverage/js-lcov.info" >&2; exit 1; }
}

coverage_score() {
  local src
  src="$(trusted_src)"
  [ -s coverage/js-lcov.info ] || { printf '%s\n' "cezar-gate: no coverage/js-lcov.info; run coverage-capture first" >&2; exit 2; }
  mkdir -p tmp
  node "$src/diffcov.mjs" --root . --base "$(fork_point)" --head HEAD --lcov coverage/js-lcov.info --json tmp/diffcov.json
}

case "${1:-}" in
  scoped) scoped ;;
  wholetree) wholetree ;;
  coverage-capture) coverage_capture ;;
  coverage-score) coverage_score ;;
  *) usage ;;
esac
