#!/usr/bin/env bash
set -u

bite=1
log="${1:-}"
if [ "${1:-}" = "--no-bite" ]; then
  bite=0
  log="${2:-}"
fi

if [ -z "$log" ] || [ ! -s "$log" ]; then
  printf 'suite-log-verdict: nothing to read at %s — the suite did not run?\n' "${log:-<no path given>}" >&2
  exit 1
fi

AFKDOCTOR_STANZA="the opt-in E2E stanza skips with a named reason and exit 0"
PROVISIONED_STANZA="tracks the live provisioned copy|the provisioned copy is not tracked"
PLATFORM_STANZAS=(
"a sibling on the run network is trusted|needs a linux run network"
"a heap blowup under SUITE_MEM_CAP_MB is named as the memory cap|needs the linux ulimit -v heap cap"
"a shard that leaves a detached writer fails the run naming it|this platform has no subreaper hand-off"
"#2021: the last line names every leaked process by pid|this platform has no subreaper hand-off"
"a domain with no output but accruing CPU is not hung while it burns|this platform has no procfs"
"#1332 an ambient TAILSCALE_AUTHKEY on the host changes nothing|the entrypoint is the linux image"
)

host_is_linux=0
[ "$(uname -s)" = "Linux" ] && host_is_linux=1

tolerates() {
  case "$1" in
  *"$AFKDOCTOR_STANZA"*) return 0 ;;
  esac
  case "$1" in
  *"${PROVISIONED_STANZA%%|*}"*)
    case "$1" in
    *"${PROVISIONED_STANZA#*|}"*) return 0 ;;
    esac
    ;;
  esac
  [ "$host_is_linux" = 0 ] || return 1
  for entry in "${PLATFORM_STANZAS[@]}"; do
    case "$1" in
    *"${entry%%|*}"*)
      case "$1" in
      *"${entry#*|}"*) return 0 ;;
      esac
      ;;
    esac
  done
  return 1
}

tolerated=0

if ! grep -qE '^# tests [0-9]+$' "$log"; then
  printf 'suite-log-verdict: %s has no TAP summary — the suite did not run, or its reporter is no longer TAP\n' "$log" >&2
  exit 1
fi

tests_count="$(grep -oE '^# tests [0-9]+' "$log" | grep -oE '[0-9]+$' | tail -n 1)"
if [ "$tests_count" = "0" ]; then
  printf 'suite-log-verdict: the suite ran no tests — the TAP summary in %s counts 0; a glob that matches nothing is not an error in node, so an empty mount or a mispathed suite reports # tests 0 and exits 0 (#593)\n' "$log" >&2
  exit 1
fi

fail_report="$(grep -E '^not ok( |$)' "$log" || true)"
fail_count="$(grep -oE '^# fail [0-9]+' "$log" | grep -oE '[0-9]+$' | tail -n 1)"
if [ -n "$fail_report" ] || { [ -n "$fail_count" ] && [ "$fail_count" -gt 0 ]; }; then
  printf 'suite-log-verdict: a test failed — the suite log says:\n' >&2
  if [ -n "$fail_report" ]; then printf '%s\n' "$fail_report" | sed 's/^/  /' >&2; fi
  if [ -n "$fail_count" ]; then printf '  # fail %s\n' "$fail_count" >&2; fi
  exit 1
fi

skip_report="$(grep -E '# SKIP' "$log" || true)"
if grep -qE '^# skipped [1-9]' "$log" && [ -z "$skip_report" ]; then
  printf 'suite-log-verdict: the summary counts skips but no skip line was found in %s\n' "$log" >&2
  exit 1
fi

if [ -n "$skip_report" ]; then
  foreign=()
  while IFS= read -r line; do
    if tolerates "$line"; then
      tolerated=$((tolerated + 1))
    else
      foreign+=("$line")
    fi
  done <<<"$skip_report"
  if [ "${#foreign[@]}" -gt 0 ]; then
    printf 'suite-log-verdict: a test skipped — the suite log says:\n' >&2
    printf '%s\n' "${foreign[@]}" | sed 's/^/  /' >&2
    exit 1
  fi
  printf 'suite-log-verdict: only by-design skips ran (%sx)\n' "$tolerated"
fi

if [ "$bite" = 1 ]; then
  if ! grep -qE '^ok [0-9]+ - \\?#119:' "$log"; then
    printf 'suite-log-verdict: the #119 gitleaks bite test neither passed nor skipped — it did not run at all\n' >&2
    exit 1
  fi
  printf 'suite-log-verdict: the #119 bite test ran and nothing skipped (%s passing)\n' "$(grep -oE '^# pass [0-9]+' "$log" | grep -oE '[0-9]+$')"
else
  passed="$(grep -oE '^# pass [0-9]+' "$log" | grep -oE '[0-9]+$')"
  if [ "$tolerated" -gt 0 ]; then
    printf 'suite-log-verdict: only by-design skips ran (%sx) and the TAP summary is present (%s passing); the #119 bite test is not part of this suite\n' "$tolerated" "$passed"
  else
    printf 'suite-log-verdict: nothing skipped and the TAP summary is present (%s passing); the #119 bite test is not part of this suite\n' "$passed"
  fi
fi
