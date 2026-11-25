#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.."

usage() {
  printf '%s\n' "usage: bash vito/cezar/cezar-gate.sh coverage-capture|coverage-score" >&2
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

coverage_capture() {
  local src globs=() g
  src="$(trusted_src)"
  while IFS= read -r g; do
    globs+=("$g")
  done < <(node --input-type=module -e 'import { COVERAGE_CAPTURE_GLOBS as g } from "./'"$src"'/afksync/afksync-suitecfg.mjs"; console.log(g.join("\n"))')
  [ "${#globs[@]}" -gt 0 ] || { printf '%s\n' "cezar-gate: no suite globs read from $src" >&2; exit 2; }
  rm -rf coverage
  mkdir -p coverage/v8
  NODE_V8_COVERAGE=coverage/v8 node .github/scripts/suite-guard.mjs "${globs[@]}"
  node harness/lib/v8tolcov.mjs --v8 coverage/v8 --out coverage --min-files 40 --strict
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
  coverage-capture) coverage_capture ;;
  coverage-score) coverage_score ;;
  *) usage ;;
esac
