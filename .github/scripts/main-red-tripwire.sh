#!/usr/bin/env bash

set -u

MODE="${1:-}"
TRACKER_TITLE='[CI] main is red'

log() { printf '[main-red-tripwire] %s\n' "$*"; }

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

api() {
  local out
  if ! out="$(gh api "$@" 2>&1)"; then
    log "gh api $* failed: $out"
    return 1
  fi
  printf '%s' "$out"
}

list_open_trackers() {
  api "repos/$REPO/issues?state=open&per_page=100" --paginate \
    --jq ".[] | select(.pull_request == null and .title == \"$TRACKER_TITLE\") | .number"
}

issue_body() {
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

comment_on() {
  api --method POST "repos/$REPO/issues/$1/comments" -f body="$2" >/dev/null \
    && log "commented on #$1"
}

close_tracker() {
  api --method PATCH "repos/$REPO/issues/$1" -f state=closed -f state_reason=completed >/dev/null \
    && log "closed #$1"
}

read_numbers() {
  NUMBERS=()
  local n
  while IFS= read -r n; do
    [ -n "$n" ] && NUMBERS+=("$n")
  done <<<"$(printf '%s\n' "$1" | sort -n)"
}

do_trip() {
  local listing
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
