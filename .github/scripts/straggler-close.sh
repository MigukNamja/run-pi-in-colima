#!/usr/bin/env bash

set -uo pipefail

BEFORE=""
AFTER=""
SINCE=""
CURSOR=""
DRY=0
FETCH=0
REF="main"
pos=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --since) SINCE="${2:-}"; shift 2 ;;
    --cursor) CURSOR="${2:-}"; shift 2 ;;
    --dry-run) DRY=1; shift ;;
    --fetch) FETCH=1; shift ;;
    --ref) REF="${2:-main}"; shift 2 ;;
    *) pos+=("$1"); shift ;;
  esac
done
BEFORE="${pos[0]:-}"
AFTER="${pos[1]:-}"

log() { printf '%s\n' "straggler: $*" >&2; }

HOLD_LABELS=" do-not-close hold "

holds() {
  local label
  for label in $1; do
    case "$HOLD_LABELS" in
      *" $label "*) return 0 ;;
    esac
  done
  return 1
}

if [[ -z "$AFTER" && ( -n "$CURSOR" || -n "$SINCE" ) ]]; then
  if [[ "$FETCH" -eq 1 ]]; then
    git fetch --quiet origin "$REF" 2>/dev/null || log "fetch of origin/$REF failed — scanning the local $REF"
  fi
  if git rev-parse --verify --quiet "origin/$REF" >/dev/null; then AFTER="origin/$REF"; else AFTER="$REF"; fi
  if [[ -n "$CURSOR" && -s "$CURSOR" ]]; then
    BEFORE="$(head -n1 "$CURSOR")"
    if ! git merge-base --is-ancestor "$BEFORE" "$AFTER" 2>/dev/null; then
      log "cursor $BEFORE is not an ancestor of $AFTER — refusing to guess a range"
      exit 2
    fi
  elif [[ -z "$SINCE" ]]; then
    log "cursor file $CURSOR is empty or missing and no --since given — pass --since <date> for the first run"
    exit 2
  fi
fi

if [[ -z "$AFTER" ]]; then
  log "no head sha given — nothing to scan"
  exit 0
fi
HEAD_SHA="$(git rev-parse "$AFTER" 2>/dev/null)" || { log "cannot resolve $AFTER"; exit 2; }

range="$AFTER"
if [[ -n "$BEFORE" && ! "$BEFORE" =~ ^0+$ ]] && git cat-file -e "$BEFORE" 2>/dev/null; then
  range="$BEFORE..$AFTER"
  SINCE=""
fi

since_args=()
[[ -n "$SINCE" ]] && since_args=(--since="$SINCE")
shas="$(git rev-list --no-merges "${since_args[@]}" "$range" 2>/dev/null)" || shas=""
if [[ -z "$shas" ]]; then
  log "no commits reachable in the scan range ($range) — nothing to check"
  [[ "$DRY" -eq 0 && -n "$CURSOR" ]] && printf '%s\n' "$HEAD_SHA" >"$CURSOR"
  exit 0
fi

declare -A FIRST_SHA=()
declare -A COUNT=()
order=""
for sha in $shas; do
  subj="$(git log -1 --format=%s "$sha" 2>/dev/null)" || continue
  case "$subj" in
    "#"[0-9]*":"*)
      list="${subj%%:*}"; entries="${list//,/ }"
      nums=""; ok=1
      for entry in $entries; do
        case "$entry" in
          "#"[0-9]*) num="${entry#\#}" ;;
          *) ok=0; break ;;
        esac
        case "$num" in *[!0-9]*|"") ok=0; break ;; esac
        nums="$nums $num"
      done
      [ "$ok" -eq 1 ] || continue
      for num in $nums; do
        if [[ -z "${FIRST_SHA[$num]+x}" ]]; then
          FIRST_SHA[$num]="$sha"
          order="$order
$num"
        fi
        COUNT[$num]=$(( ${COUNT[$num]:-0} + 1 ))
      done
      ;;
  esac
done

closed=0 failed=0 held=0 would=0 unavailable=0
while IFS= read -r num; do
  [[ -n "$num" ]] || continue
  sha="${FIRST_SHA[$num]}"
  sha7="$(git rev-parse --short "$sha" 2>/dev/null)" || sha7="${sha:0:7}"
  k="${COUNT[$num]}"
  [[ "$k" -eq 1 ]] && word="commit" || word="commits"
  meta="$(gh issue view "$num" --json state,labels --jq '(.state + " " + ([.labels[].name] | join(" ")))' 2>/dev/null)" || meta=""
  state="${meta%% *}"
  labels="${meta#* }"
  if [[ "$state" == "CLOSED" ]]; then
    log "#$num already closed — skipped (idempotent re-push)"
    continue
  fi
  if [[ "$state" != "OPEN" ]]; then
    log "#$num: tracker state unavailable ('${state:-none}') — leaving it open for the next landing"
    unavailable=$((unavailable + 1))
    continue
  fi
  if [[ -n "$labels" ]] && holds "$labels"; then
    log "#$num held — a hold label (${HOLD_LABELS% }) says leave it open; every later landing honors it the same way"
    held=$((held + 1))
    continue
  fi
  if [[ "$DRY" -eq 1 ]]; then
    log "would close #$num ($k $word, first $sha7)"
    would=$((would + 1))
    continue
  fi
  if gh issue close "$num" --comment "Closed on merge: $k $word with \`#$num:\` subjects reached main at $sha7 (push-straggler check, #260 — a close must imply merged)."; then
    log "#$num closed on merge ($sha7)"
    node .github/scripts/settle-parents.mjs settle "$num" || log "#$num: umbrella parent check failed — the pick sweep retries"
    closed=$((closed + 1))
  else
    log "#$num: close failed — it stays open; the next landing retries"
    failed=$((failed + 1))
  fi
done <<<"$order"

if [[ "$DRY" -eq 1 ]]; then
  log "dry run — would close $would, held $held; nothing closed, no cursor written, no umbrella sweep"
  exit 0
fi

node .github/scripts/settle-parents.mjs sweep || log "umbrella sweep failed — the next run retries"

if [[ -n "$CURSOR" && "$failed" -eq 0 && "$unavailable" -eq 0 ]]; then
  printf '%s\n' "$HEAD_SHA" >"$CURSOR"
fi

log "done — closed $closed, failed $failed, held $held (failures never fail the run; an unadvanced cursor or the next scan retries)"
exit 0
