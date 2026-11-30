#!/usr/bin/env bash
set -u

TRACKER_TITLE='[main] nightly verify is red'
REF="${MAIN_RED_REF:-main}"
VERIFY_CMD="${MAIN_RED_VERIFY_CMD:-bash .github/scripts/verify-local.sh --all --strict}"
ROOT="$(cd "${BASH_SOURCE[0]%/*}/../.." && pwd)"

log() { printf '[main-red-check] %s\n' "$*"; }
soft_fail() { log "ERROR: $*"; exit 0; }

command -v gh >/dev/null 2>&1 || soft_fail "gh is not installed — cannot reach the tracker, doing nothing"
REPO="${MAIN_RED_REPO:-$(gh repo view --json nameWithOwner --jq .nameWithOwner 2>/dev/null)}"
[ -n "$REPO" ] || soft_fail "cannot resolve the repo — nowhere to look, doing nothing"

SHA="$(git -C "$ROOT" rev-parse "$REF" 2>/dev/null)" || soft_fail "no ref $REF — nothing to verify"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/main-red-check.XXXXXX")" || soft_fail "no scratch dir"
trap 'rm -rf "$WORK"' EXIT
LOG="$WORK/verify.log"

git clone --quiet --local --no-hardlinks "$ROOT" "$WORK/tree" && git -C "$WORK/tree" checkout --quiet "$SHA" \
  || soft_fail "cannot check out $SHA into a clean tree"
[ -d "$ROOT/node_modules" ] && { cp -a "$ROOT/node_modules" "$WORK/tree/node_modules" || soft_fail "cannot copy node_modules into the clean tree"; }
(cd "$WORK/tree" && bash -c "$VERIFY_CMD") >"$LOG" 2>&1
STATUS=$?
log "verify exited $STATUS at $SHA"

list_open_trackers() {
  set -o pipefail
  gh issue list -R "$REPO" --state open --limit 200 --json number,title \
    --jq ".[] | select(.title == \"$TRACKER_TITLE\") | .number" | sort -n
}

red_body() {
  printf '%s\n' "\`verify-local --all\` failed on \`$REF\` at $SHA (exit $STATUS)." "" \
    "Last lines of the log:" "" '```' "$(tail -n 40 "$LOG")" '```'
}

NUMBERS=()
LISTING="$(list_open_trackers)" || soft_fail "cannot list open issues — leaving the tracker state alone"
while IFS= read -r n; do [ -n "$n" ] && NUMBERS+=("$n"); done <<<"$LISTING"

if [ "$STATUS" -ne 0 ]; then
  if [ "${#NUMBERS[@]}" -eq 0 ]; then
    gh issue create -R "$REPO" --title "$TRACKER_TITLE" --body "$(red_body)" >/dev/null && log "opened the tracker"
  else
    for extra in "${NUMBERS[@]:1}"; do
      gh issue close -R "$REPO" "$extra" --reason "not planned" \
        --comment "Duplicate tracker — consolidated into #${NUMBERS[0]}." >/dev/null
    done
    gh issue comment -R "$REPO" "${NUMBERS[0]}" --body "Still red. $(red_body)" >/dev/null && log "commented on #${NUMBERS[0]}"
  fi
else
  for n in ${NUMBERS[@]+"${NUMBERS[@]}"}; do
    gh issue close -R "$REPO" "$n" --reason completed \
      --comment "Main is green again at $SHA — closing this tracker." >/dev/null && log "closed #$n"
  done
  [ "${#NUMBERS[@]}" -eq 0 ] && log "green, no open tracker — nothing to do"
fi
exit 0
