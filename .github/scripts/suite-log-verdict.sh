#!/usr/bin/env bash
set -u

log="${1:-}"

if [ -z "$log" ] || [ ! -s "$log" ]; then
  printf 'suite-log-verdict: nothing to read at %s — the suite did not run?\n' "${log:-<no path given>}" >&2
  exit 1
fi

if ! grep -qE '^# tests [0-9]+$' "$log"; then
  printf 'suite-log-verdict: %s has no TAP summary — the suite did not run, or its reporter is no longer TAP\n' "$log" >&2
  exit 1
fi

if grep -qE '^# skipped [1-9]' "$log"; then
  printf 'suite-log-verdict: a test skipped — the suite log says:\n' >&2
  grep -nE 'SKIP|^# skipped' "$log" | sed 's/^/  /' >&2
  exit 1
fi

if ! grep -qE '^ok [0-9]+ - \\?#119:' "$log"; then
  printf 'suite-log-verdict: the #119 gitleaks bite test neither passed nor skipped — it did not run at all\n' >&2
  exit 1
fi

printf 'suite-log-verdict: the #119 bite test ran and nothing skipped (%s passing)\n' "$(grep -oE '^# pass [0-9]+' "$log" | grep -oE '[0-9]+$')"
