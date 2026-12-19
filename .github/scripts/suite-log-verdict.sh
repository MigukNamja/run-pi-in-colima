#!/usr/bin/env bash
set -u

bite=1
reason=0
log=""
for arg in "$@"; do
  case "$arg" in
  --no-bite) bite=0 ;;
  --reason) reason=1 ;;
  *)
    if [ -z "$log" ]; then
      log="$arg"
    else
      printf 'suite-log-verdict: %s is not a flag this script reads — it takes [--no-bite] [--reason] <log>\n' "$arg" >&2
      exit 1
    fi
    ;;
  esac
done

tokens=()
note() {
  [ "$reason" = 1 ] && return 0
  printf '%s\n' "$1"
}
refuse() {
  local token="$1"
  shift
  printf '%s\n' "$*" >&2
  tokens+=("$token")
  [ "$reason" = 0 ] && exit 1
  return 0
}

if [ -z "$log" ] || [ ! -s "$log" ]; then
  refuse no-log "suite-log-verdict: nothing to read at ${log:-<no path given>} — the suite did not run?"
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
"every row the linux sampler builds carries the command its process runs|the sampler walks /proc only on linux"
"sampling a tree that is dying never throws and never yields a half row|the sampler walks /proc only on linux"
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
  refuse no-tap "suite-log-verdict: $log has no TAP summary — the suite did not run, or its reporter is no longer TAP"
fi

tests_count="$(grep -oE '^# tests [0-9]+' "$log" | grep -oE '[0-9]+$' | tail -n 1)"
if [ "$tests_count" = "0" ]; then
  refuse no-tests "suite-log-verdict: the suite ran no tests — the TAP summary in $log counts 0; a glob that matches nothing is not an error in node, so an empty mount or a mispathed suite reports # tests 0 and exits 0 (#593)"
fi

fail_report="$(grep -E '^not ok( |$)' "$log" || true)"
fail_count="$(grep -oE '^# fail [0-9]+' "$log" | grep -oE '[0-9]+$' | tail -n 1)"
if [ -n "$fail_report" ] || { [ -n "$fail_count" ] && [ "$fail_count" -gt 0 ]; }; then
  printf 'suite-log-verdict: a test failed — the suite log says:\n' >&2
  if [ -n "$fail_report" ]; then printf '%s\n' "$fail_report" | sed 's/^/  /' >&2; fi
  if [ -n "$fail_count" ]; then printf '  # fail %s\n' "$fail_count" >&2; fi
  refuse failed-tests "suite-log-verdict: a test failed"
fi

skip_report="$(grep -E '# SKIP' "$log" || true)"
if grep -qE '^# skipped [1-9]' "$log" && [ -z "$skip_report" ]; then
  refuse skip-unexplained "suite-log-verdict: the summary counts skips but no skip line was found in $log"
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
    refuse skip-foreign "suite-log-verdict: a test skipped"
  fi
  note "suite-log-verdict: only by-design skips ran (${tolerated}x)"
fi

if [ "$bite" = 1 ]; then
  if ! grep -qE '^ok [0-9]+ - \\?#119:' "$log"; then
    refuse bite-missing "suite-log-verdict: the #119 gitleaks bite test neither passed nor skipped — it did not run at all"
  fi
  note "suite-log-verdict: the #119 bite test ran and nothing skipped ($(grep -oE '^# pass [0-9]+' "$log" | grep -oE '[0-9]+$') passing)"
else
  passed="$(grep -oE '^# pass [0-9]+' "$log" | grep -oE '[0-9]+$')"
  if [ "$tolerated" -gt 0 ]; then
    note "suite-log-verdict: only by-design skips ran (${tolerated}x) and the TAP summary is present (${passed} passing); the #119 bite test is not part of this suite"
  else
    note "suite-log-verdict: nothing skipped and the TAP summary is present (${passed} passing); the #119 bite test is not part of this suite"
  fi
fi

if [ "$reason" = 1 ]; then
  if [ "${#tokens[@]}" -gt 0 ]; then
    printf '%s\n' "${tokens[*]}"
    exit 1
  fi
  exit 0
fi
