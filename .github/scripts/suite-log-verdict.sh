#!/usr/bin/env bash
# suite-log-verdict.sh — the CI job's verdict over the offline suite's log (#139).
#
# test/secretgate.test.mjs skips its gitleaks bite test when it finds no
# gitleaks binary. That skip is GREEN, so the test can silently not run — and
# .gitleaks.toml's fixture allowlist then has no automation behind it: widen
# the entry back to path-only and every job stays green. #119 fixed the
# allowlist; this is the guard that the fix is still exercised, which is why
# the npm-test job installs the pinned binary AND reads its own log here.
#
# Not part of bin/lib: everything there is on the shipped-files manifest and
# would land in provisioned repos (test/shippedmanifest.test.mjs). This file
# is CI-owned, and the suite executes it against synthetic logs rather than
# grepping it (test/citestjob.test.mjs), so the parsing is tested behaviour.
#
# Usage: suite-log-verdict.sh LOG   → 0 = trustworthy green, 1 = refuse.
# Fail-closed on purpose: a log this cannot read as the suite's TAP output is
# a failure, never a pass — "cannot tell" must not look like "green".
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

# Any skip fails: this suite is offline and hermetic, so a skip means a test
# did not run. The #119 bite test is the one that can, and it says so itself.
if grep -qE '^# skipped [1-9]' "$log"; then
  printf 'suite-log-verdict: a test skipped — the suite log says:\n' >&2
  grep -nE 'SKIP|^# skipped' "$log" | sed 's/^/  /' >&2
  exit 1
fi

# node escapes a test name's leading "#" in TAP (`ok 25 - \#119: ...`); the
# pre-#139 CI log shows the same test unescaped, so accept either spelling.
if ! grep -qE '^ok [0-9]+ - \\?#119:' "$log"; then
  printf 'suite-log-verdict: the #119 gitleaks bite test neither passed nor skipped — it did not run at all\n' >&2
  exit 1
fi

printf 'suite-log-verdict: the #119 bite test ran and nothing skipped (%s passing)\n' "$(grep -oE '^# pass [0-9]+' "$log" | grep -oE '[0-9]+$')"
