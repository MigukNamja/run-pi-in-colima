#!/usr/bin/env bash
# main-red-tripwire.sh — CI tripwire for a red main branch (#196).
#
# Branch protection on main requires the three check contexts (test /
# secret-scan / workflow-lint), but required status checks gate PR merges
# only — and this repo lands work by direct push (the #188 end-of-run sync
# is a local ff-merge + push). So a red main was detected only when a human
# happened to look: the #179→#180 collision landed red and stayed red for
# two days. The test workflow calls this script with:
#
#   trip     — a previous step failed (the `if: failure()` step): open the
#              ONE tracking issue titled `[CI] main is red`, or comment on
#              it with this run's facts if it already exists (run link,
#              failing job, head sha);
#   recover  — the whole job succeeded (the `if: success()` step): comment
#              "main is green again" on the tracker and close it.
#
# Idempotent by search-before-create against the REST issues LIST — not the
# search API, whose index lags and could double-create — so at most one OPEN
# tracker exists. If two are ever open anyway (a lag race), the oldest stays
# canonical and the rest are closed as duplicates. No loop: issue creation
# triggers nothing — no workflow here listens to issue events, and events
# from the default github.token never trigger workflow runs.
#
# Never fails the caller: every exit is 0. The run's conclusion belongs to
# the suite — bookkeeping must not make a red run redder or a green run red.
# Every failed API call is logged to the step log and swallowed.
#
# CI-owned like suite-log-verdict.sh (nothing under .github/ is on the
# shipped-files manifest). Executed against a fake `gh` by
# test/citripwire.test.mjs — the trip/recover decision tree is behaviour,
# not prose (the citestjob precedent). Uses `gh` (preinstalled on hosted
# runners) and the default GITHUB_TOKEN with issues:write — no PAT, no new
# secrets. Bash 3.2-safe like bin/lib (no namerefs, no mapfile); set -u.

set -u

MODE="${1:-}"
TRACKER_TITLE='[CI] main is red'

log() { printf '[main-red-tripwire] %s\n' "$*"; }

# Report, swallow, exit 0 — see "never fails the caller" above.
soft_fail() {
  log "ERROR: $*"
  exit 0
}

REPO="${GITHUB_REPOSITORY:-}"
[ -n "$REPO" ] || soft_fail "GITHUB_REPOSITORY is not set — nowhere to look, doing nothing"
command -v gh >/dev/null 2>&1 || soft_fail "gh is not installed — cannot reach the tracker, doing nothing"

SHA="${GITHUB_SHA:-unknown sha}"
RUN_URL="${GITHUB_SERVER_URL:-https://github.com}/$REPO/actions/runs/${GITHUB_RUN_ID:-0}"
FAILING_JOB="${FAILING_JOB:-${GITHUB_JOB:-unknown job}}"

# gh api wrapper: prints the response; on failure logs why and returns
# non-zero (never fatal — every caller decides and swallows).
api() {
  local out
  if ! out="$(gh api "$@" 2>&1)"; then
    log "gh api $* failed: $out"
    return 1
  fi
  printf '%s' "$out"
}

# Open issues carrying the exact tracker title, one number per line. The
# REST issues list also returns pull requests — excluded here (a PR is not
# the tracker; its number space is shared).
list_open_trackers() {
  api "repos/$REPO/issues?state=open&per_page=100" --paginate \
    --jq ".[] | select(.pull_request == null and .title == \"$TRACKER_TITLE\") | .number"
}

issue_body() {
  # The three facts #196 asks the tracker to carry: run link, failing job,
  # head sha.
  printf '%s\n' \
    "A push to \`main\` failed the \`test\` workflow." \
    "" \
    "- **Run:** $RUN_URL" \
    "- **Failing job:** $FAILING_JOB" \
    "- **Head sha:** $SHA" \
    "" \
    "This issue is opened automatically by the CI tripwire (#196), updated with a comment for every further failing push to main, and closed automatically by the first green push to main."
}

trip_comment_body() {
  printf '%s\n' \
    "Still red — another failing push to \`main\`:" \
    "" \
    "- **Run:** $RUN_URL" \
    "- **Failing job:** $FAILING_JOB" \
    "- **Head sha:** $SHA"
}

recover_comment_body() {
  printf '%s\n' \
    "Main is green again — closing this tracker." \
    "" \
    "- **Run:** $RUN_URL" \
    "- **Head sha:** $SHA"
}

create_tracker() {
  api --method POST "repos/$REPO/issues" \
      -f title="$TRACKER_TITLE" -f body="$(issue_body)" >/dev/null \
    && log "opened the tracker issue (first red run: $RUN_URL)"
}

comment_on() {   # $1 = issue number, $2 = body
  api --method POST "repos/$REPO/issues/$1/comments" -f body="$2" >/dev/null \
    && log "commented on #$1"
}

close_tracker() {   # $1 = issue number
  api --method PATCH "repos/$REPO/issues/$1" -f state=closed -f state_reason=completed >/dev/null \
    && log "closed #$1"
}

# Numbers one per line → NUMBERS array, blanks dropped, sorted ascending so
# the OLDEST tracker is first (the REST list is newest-first) and canonical.
read_numbers() {
  NUMBERS=()
  local n
  while IFS= read -r n; do
    [ -n "$n" ] && NUMBERS+=("$n")
  done <<<"$(printf '%s\n' "$1" | sort -n)"
}

do_trip() {
  local listing
  # A failed search must refuse to create: creating blind is how duplicates
  # happen, and "at most one open tracker" is the invariant (#196).
  listing="$(list_open_trackers)" \
    || soft_fail "cannot list open issues — refusing to create a tracker that might duplicate one"
  read_numbers "$listing"
  case "${#NUMBERS[@]}" in
    0)
      create_tracker
      ;;
    1)
      comment_on "${NUMBERS[0]}" "$(trip_comment_body)"
      ;;
    *)
      # Should not happen; the invariant is repaired, not trusted.
      local extra
      for extra in "${NUMBERS[@]:1}"; do
        comment_on "$extra" "Duplicate tracker — consolidating into #${NUMBERS[0]} and closing this one."
        close_tracker "$extra"
      done
      comment_on "${NUMBERS[0]}" "$(trip_comment_body)"
      ;;
  esac
}

do_recover() {
  local listing
  listing="$(list_open_trackers)" \
    || soft_fail "cannot list open issues — the tracker stays open until a green run that can list issues"
  read_numbers "$listing"
  local n
  for n in ${NUMBERS[@]+"${NUMBERS[@]}"}; do
    comment_on "$n" "$(recover_comment_body)"
    close_tracker "$n"
  done
  [ "${#NUMBERS[@]}" -eq 0 ] && log "no open tracker — nothing to do"
  return 0
}

case "$MODE" in
  trip)    do_trip ;;
  recover) do_recover ;;
  *)       soft_fail "usage: main-red-tripwire.sh <trip|recover> (got: ${MODE:-<none>})" ;;
esac

exit 0
