#!/usr/bin/env bash
# straggler-close.sh — the push-straggler check (#260): every issue named by
# a `#<n>:` commit subject that reached main must be CLOSED.
#
# The launcher closes an issue only at its own landed boundary (a close must
# imply merged — #260), fail-soft by design: a failed, hung or unauthenticated
# gh call there leaves the issue open even though its commits reached main
# ("closing #N failed — it stays open; the push straggler check closes it
# after the next landing"). This script is that check. It runs on every push
# to main, scans the landed range's commit subjects for `#<n>:` prefixes, and
# closes the still-open ones, with the landing evidence in the closing
# comment. The trunk-based invariant stays intact: an issue is closed only
# after its work is reachable from main — one push later at worst.
#
# Inputs (from the workflow): $1 = github.event.before (the push's old head;
# all-zeros on a new branch), $2 = the pushed head sha. The scan range is
# before..after when before is a real object, else the single after commit,
# bounded at 200 commits.
#
# Idempotent: an already-closed issue is skipped (state first, then close).
# Never fails the workflow: every exit is 0 — bookkeeping must not redden a
# green push (the #196 tripwire's rule). Failures are logged and swallowed.
#
# CI-owned like main-red-tripwire.sh (nothing under .github/ ships to
# provisioned repos). Executed against a fake `gh` by test/straggler.test.mjs.

set -uo pipefail

BEFORE="${1:-}"
AFTER="${2:-}"
MAX_SCAN=200

log() { printf '%s\n' "straggler: $*" >&2; }

if [[ -z "$AFTER" ]]; then
  log "no head sha given — nothing to scan"
  exit 0
fi

# Resolve the scan range. A force push or a fresh branch can leave BEFORE
# unreachable (or all-zeros) — fall back to the single pushed commit; a range
# deeper than the checkout's history fails the rev-list and degrades the same
# way (bounded loss, logged).
range="$AFTER"
if [[ -n "$BEFORE" && ! "$BEFORE" =~ ^0+$ ]] && git cat-file -e "$BEFORE" 2>/dev/null; then
  range="$BEFORE..$AFTER"
fi

shas="$(git rev-list --no-merges -"$MAX_SCAN" "$range" 2>/dev/null)" || shas=""
if [[ -z "$shas" ]]; then
  log "no commits reachable in the scan range ($range) — nothing to check"
  exit 0
fi

# First-appearance order: issue number → the first sha carrying its subject.
declare -A FIRST_SHA=()
declare -A COUNT=()
order=""
for sha in $shas; do
  subj="$(git log -1 --format=%s "$sha" 2>/dev/null)" || continue
  case "$subj" in
    "#"[0-9]*": "*|"#"[0-9]*":")
      num="${subj%%:*}"; num="${num#\#}"
      # Exact whole-number guard (#182's class): a prefix must never swallow.
      case "$num" in *[!0-9]*|"") continue ;; esac
      if [[ -z "${FIRST_SHA[$num]+x}" ]]; then
        FIRST_SHA[$num]="$sha"
        order="$order
$num"
      fi
      COUNT[$num]=$(( ${COUNT[$num]:-0} + 1 ))
      ;;
  esac
done

closed=0 failed=0
while IFS= read -r num; do
  [[ -n "$num" ]] || continue
  sha="${FIRST_SHA[$num]}"
  sha7="$(git rev-parse --short "$sha" 2>/dev/null)" || sha7="${sha:0:7}"
  k="${COUNT[$num]}"
  [[ "$k" -eq 1 ]] && word="commit" || word="commits"
  state="$(gh issue view "$num" --json state --jq .state 2>/dev/null)" || state=""
  if [[ "$state" == "CLOSED" ]]; then
    log "#$num already closed — skipped (idempotent re-push)"
    continue
  fi
  if [[ "$state" != "OPEN" ]]; then
    log "#$num: tracker state unavailable ('${state:-none}') — leaving it open for the next landing"
    continue
  fi
  if gh issue close "$num" --comment "Closed on merge: $k $word with \`#$num:\` subjects reached main at $sha7 (push-straggler check, #260 — a close must imply merged)."; then
    log "#$num closed on merge ($sha7)"
    closed=$((closed + 1))
  else
    log "#$num: close failed — it stays open; the next landing retries"
    failed=$((failed + 1))
  fi
done <<<"$order"

log "done — closed $closed, failed $failed (failures never fail the workflow; the next push retries)"
exit 0
