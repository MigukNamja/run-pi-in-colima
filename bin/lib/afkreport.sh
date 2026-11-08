
AFKREPORT_RULE=""
_afkreport_rule_init() {
  local i
  for ((i = 0; i < 55; i++)); do AFKREPORT_RULE="${AFKREPORT_RULE}━"; done
  return 0
}
_afkreport_rule_init
AFKREPORT_MARKER=.sandcastle/last-sync-refused

afkreport_banner() {
  printf '\n%s\n%s\n%s\n\n' "$AFKREPORT_RULE" "$1" "$AFKREPORT_RULE" >> "$2"
  return 0
}

afkreport_pin_base() {
  AFKREPORT_BASE="$(git rev-parse HEAD 2>/dev/null)" || AFKREPORT_BASE=""
  AFKREPORT_HOSTBRANCH="$(git rev-parse --abbrev-ref HEAD 2>/dev/null)" || AFKREPORT_HOSTBRANCH=""
  return 0
}

bounded_gh() {
  local out="$1" tmo="$2" rc=0 gpid kpid
  shift 2
  "$@" >"$out" 2>/dev/null &
  gpid=$!
  ( sleep "$tmo" && kill "$gpid" 2>/dev/null ) >/dev/null 2>&1 &
  kpid=$!
  wait "$gpid" || rc=$?
  kill "$kpid" 2>/dev/null || true
  wait "$kpid" 2>/dev/null || true
  return "$rc"
}

afkreport_gh_state() {
  local n="$1" tmp out
  tmp="$(mktemp "${TMPDIR:-/tmp}/afkreport-gh.XXXXXX")" || return 1
  if bounded_gh "$tmp" "${AFKREPORT_GH_TIMEOUT:-10}" gh issue view "$n" --json state --jq .state; then
    out="$(cat "$tmp" 2>/dev/null)"
    rm -f "$tmp"
    printf '%s' "$out"
    return 0
  fi
  rm -f "$tmp"
  return 1
}

afkreport_tracker_state() {
  local out
  command -v gh >/dev/null 2>&1 || { printf 'tracker unavailable'; return 0; }
  if out="$(afkreport_gh_state "$1")" && [[ -n "$out" ]]; then
    case "$out" in
      CLOSED) printf 'closed' ;;
      OPEN) printf 'still open' ;;
      *) printf 'tracker unavailable' ;;
    esac
    return 0
  fi
  printf 'tracker unavailable'
  return 0
}

afkreport_plural() {
  if [[ "$1" -eq 1 ]]; then printf '%s' "$2"; else printf '%s' "$3"; fi
  return 0
}

afkreport_numbers() {
  printf '%s' "$1" | awk -F'\t' '!seen[$1]++ { print $1 }'
}

afkreport_scan_attribution() {
  AFKREPORT_RECS=""
  AFKREPORT_COUNT=0
  local sha sha7 subj num
  while IFS= read -r sha; do
    [[ -n "$sha" ]] || continue
    AFKREPORT_COUNT=$((AFKREPORT_COUNT + 1))
    subj="$(git show -s --format=%s "$sha" 2>/dev/null)" || subj=""
    sha7="$(git rev-parse --short "$sha" 2>/dev/null)" || sha7="${sha:0:7}"
    case "$subj" in
      "#"[0-9]*": "*|"#"[0-9]*":")
        num="${subj%%:*}"; num="${num#\#}"
        case "$num" in *[!0-9]*|"") continue ;; esac
        AFKREPORT_RECS="${AFKREPORT_RECS}${num}	${sha7}	${subj}
"
        ;;
    esac
  done < <(git rev-list --reverse "$1" 2>/dev/null)
  AFKREPORT_NUMS="$(afkreport_numbers "$AFKREPORT_RECS")"
  return 0
}

afkreport_clist() {
  printf '%s' "$AFKREPORT_RECS" | awk -F'\t' -v n="$1" '$1 == n { k++; if (out != "") out = out ", "; out = out $2 " \"" $3 "\"" } END { print k "\t" out }'
}

afkreport_issue_banners() {
  local hostbranch="$1" log="$2" n state line k clist word
  AFKREPORT_STATES=""
  while IFS= read -r n; do
    [[ -n "$n" ]] || continue
    state="$(afkreport_tracker_state "$n")"
    AFKREPORT_STATES="${AFKREPORT_STATES}${n}	${state}
"
    line="$(afkreport_clist "$n")"
    k="${line%%	*}"
    clist="${line#*	}"
    word="$(afkreport_plural "$k" commit commits)"
    if [[ "$state" == "closed" ]]; then
      afkreport_banner "✔ ISSUE #$n closed on merge — $k $word synced to $hostbranch · tracker state: closed · $clist" "$log"
    elif [[ "$state" == "still open" ]]; then
      afkreport_banner "⚠ ISSUE #$n NOT CLOSED — $k $word synced to $hostbranch but the tracker still shows it open; the push-straggler check closes it after the next landing · $clist" "$log"
    else
      afkreport_banner "✔ ISSUE #$n synced to $hostbranch — $k $word · tracker state: $state (closure rides the push-straggler check) · $clist" "$log"
    fi
  done <<<"$AFKREPORT_NUMS"
  return 0
}

afkreport_summary() {
  local hostbranch="$1" log="$2" n state item items="" count iword cword
  count="$AFKREPORT_COUNT"
  while IFS= read -r n; do
    [[ -n "$n" ]] || continue
    state="$(printf '%s' "$AFKREPORT_STATES" | awk -F'\t' -v n="$n" '$1 == n { print $2; exit }')"
    if [[ "$state" == "still open" ]]; then
      item="#$n (still open → blocked)"
    else
      item="#$n"
    fi
    if [[ -z "$items" ]]; then items="$item"; else items="$items, $item"; fi
  done <<<"$AFKREPORT_NUMS"
  if [[ -n "$AFKREPORT_NUMS" ]]; then
    n="$(printf '%s' "$AFKREPORT_NUMS" | grep -c . || true)"
    iword="$(afkreport_plural "$n" issue issues)"
    cword="$(afkreport_plural "$count" commit commits)"
    afkreport_banner "■ RUN END — $n $iword touched: $items · $count $cword synced to $hostbranch" "$log"
  else
    cword="$(afkreport_plural "$count" commit commits)"
    afkreport_banner "■ RUN END — issue attribution unavailable (no \"#<n>:\" commit subjects in the synced work) · $count $cword synced to $hostbranch" "$log"
  fi
  return 0
}

afkreport_emit() {
  local base="$1" hostbranch="${2:-HEAD}" log="$3"
  if [[ -z "$base" ]]; then
    afkreport_banner "■ RUN END — issue attribution unavailable · sync outcome unknown (run base unavailable)" "$log"
    return 0
  fi
  afkreport_scan_attribution "$base..HEAD"
  if [[ "$AFKREPORT_COUNT" -eq 0 ]]; then
    if afkreport_has_staged "$hostbranch"; then
      afkreport_emit_staged "$hostbranch" "$log"
      return 0
    fi
    afkreport_banner "■ RUN END — issue attribution unavailable · sync outcome: nothing to sync (no agent commits reached $hostbranch)" "$log"
    return 0
  fi
  afkreport_issue_banners "$hostbranch" "$log"
  afkreport_summary "$hostbranch" "$log"
  return 0
}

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

afkreport_has_staged() {
  local branch="afk/staging" c
  git rev-parse -q --verify "$branch" >/dev/null 2>&1 || return 1
  c="$(git rev-list --count "${1:-HEAD}..$branch" 2>/dev/null)" || return 1
  [[ "$c" -gt 0 ]]
}

afkreport_emit_staged() {
  local hostbranch="${1:-HEAD}" log="$2" branch="afk/staging"
  local n state line k clist word items_n count iword cword
  afkreport_refusal_record "$branch" "$hostbranch"
  afkreport_scan_attribution "$hostbranch..$branch"
  count="$AFKREPORT_COUNT"
  while IFS= read -r n; do
    [[ -n "$n" ]] || continue
    state="$(afkreport_tracker_state "$n")"
    line="$(afkreport_clist "$n")"
    k="${line%%	*}"
    clist="${line#*	}"
    word="$(afkreport_plural "$k" commit commits)"
    afkreport_banner "◆ ISSUE #$n staged — $k $word on $branch, not yet merged into $hostbranch · tracker state: $state · $clist" "$log"
  done <<<"$AFKREPORT_NUMS"
  if [[ -n "$AFKREPORT_NUMS" ]]; then
    items_n="$(printf '%s' "$AFKREPORT_NUMS" | grep -c . || true)"
    iword="$(afkreport_plural "$items_n" issue issues)"
    cword="$(afkreport_plural "$count" commit commits)"
    afkreport_banner "■ RUN END — sync refused: $items_n $iword staged on $branch ($count $cword, recovery guide above) — nothing reached $hostbranch yet" "$log"
  else
    cword="$(afkreport_plural "$count" commit commits)"
    afkreport_banner "■ RUN END — sync refused: $count $cword staged on $branch (no \"#<n>:\" subjects; recovery guide above) — nothing reached $hostbranch yet" "$log"
  fi
  return 0
}

afkreport_sync_failed() {
  afkreport_banner "■ RUN END — sync failed: nothing reached ${2:-HEAD} · issue attribution unavailable · agent branch preserved: $1 (recovery guide on the terminal)" "$3"
  return 0
}
