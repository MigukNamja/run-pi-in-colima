afkreport_refusal_record() {
  local tip count
  tip="$(git rev-parse "$1" 2>/dev/null)" || return 0
  count="$(git rev-list --count "$2..$1" 2>/dev/null)" || return 0
  mkdir -p "$(dirname "$AFKREPORT_MARKER")" 2>/dev/null || true
  printf 'branch %s\nhost %s\ntip %s\ncount %s\nat %s\n' \
    "$1" "$2" "$tip" "$count" "$(date -u +%Y-%m-%dT%H:%M:%SZ 2>/dev/null)" \
    > "$AFKREPORT_MARKER" 2>/dev/null || true
  return 0
}

afkreport_reconcile_note() {
  afkreport_banner "$1" "$2"
  printf '%s\n' "$1"
  return 0
}

afkreport_reconcile_parse() {
  AFKREPORT_REC_BRANCH="" AFKREPORT_REC_HOST="" AFKREPORT_REC_TIP="" AFKREPORT_REC_COUNT=""
  local key value
  while read -r key value; do
    case "$key" in
      branch) AFKREPORT_REC_BRANCH="$value" ;;
      host)   AFKREPORT_REC_HOST="$value" ;;
      tip)    AFKREPORT_REC_TIP="$value" ;;
      count)  AFKREPORT_REC_COUNT="$value" ;;
    esac
  done < "$AFKREPORT_MARKER" 2>/dev/null || true
  return 0
}

afkreport_reconcile_valid() {
  [[ "$AFKREPORT_REC_TIP" =~ ^[0-9a-f]{40}$ && -n "$AFKREPORT_REC_BRANCH" \
    && -n "$AFKREPORT_REC_HOST" && "$AFKREPORT_REC_COUNT" =~ ^[0-9]+$ ]]
}

afkreport_reconcile_ref() {
  local ref="$AFKREPORT_REC_HOST"
  if ! git rev-parse -q --verify "$ref" >/dev/null 2>&1; then
    ref="$1"
    if [[ -z "$ref" ]] || ! git rev-parse -q --verify "$ref" >/dev/null 2>&1; then
      return 1
    fi
  fi
  printf '%s' "$ref"
}

afkreport_reconcile_reached() {
  local log="$1" ref="$2" sha7 note
  sha7="$(git rev-parse --short "$AFKREPORT_REC_TIP" 2>/dev/null)" || sha7="${AFKREPORT_REC_TIP:0:7}"
  note="prior run's staged commits (tip $sha7, $AFKREPORT_REC_COUNT commit(s)) are reachable from $ref — refusal record reconciled."
  afkreport_reconcile_note "$note" "$log"
  rm -f "$AFKREPORT_MARKER" 2>/dev/null || true
}

afkreport_reconcile_gone() {
  afkreport_reconcile_note "prior run's staged work is gone — branch deleted, not merged." "$1"
  rm -f "$AFKREPORT_MARKER" 2>/dev/null || true
}

afkreport_reconcile_cherry() {
  local ref="$1" cherry_out
  git rev-parse -q --verify "$AFKREPORT_REC_TIP^{commit}" >/dev/null 2>&1 || return 1
  cherry_out="$(git cherry "$ref" "$AFKREPORT_REC_TIP" 2>/dev/null)" || cherry_out=""
  [[ -n "$cherry_out" && "$(printf '%s\n' "$cherry_out" | grep -c '^+' || true)" -eq 0 ]]
}

afkreport_reconcile() {
  local curhost="$1" log="$2" ref
  [[ -f $AFKREPORT_MARKER ]] || return 0
  afkreport_reconcile_parse
  if ! afkreport_reconcile_valid; then
    rm -f "$AFKREPORT_MARKER" 2>/dev/null || true
    return 0
  fi
  ref="$(afkreport_reconcile_ref "$curhost")" || return 0
  if git merge-base --is-ancestor "$AFKREPORT_REC_TIP" "$ref" >/dev/null 2>&1; then
    afkreport_reconcile_reached "$log" "$ref"
    return 0
  fi
  if git rev-parse -q --verify "$AFKREPORT_REC_BRANCH" >/dev/null 2>&1; then
    return 0
  fi
  if afkreport_reconcile_cherry "$ref"; then
    afkreport_reconcile_reached "$log" "$ref"
    return 0
  fi
  afkreport_reconcile_gone "$log"
  return 0
}
