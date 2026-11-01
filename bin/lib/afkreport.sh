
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

afkreport_emit() {
  local base="$1" hostbranch="${2:-HEAD}" log="$3"
  local sha sha7 subj num recs="" nums="" states="" n k word clist state item items=""
  local count=0

  if [[ -n "$base" ]]; then
    while IFS= read -r sha; do
      [[ -n "$sha" ]] || continue
      count=$((count + 1))
      subj="$(git show -s --format=%s "$sha" 2>/dev/null)" || subj=""
      sha7="$(git rev-parse --short "$sha" 2>/dev/null)" || sha7="${sha:0:7}"
      case "$subj" in
        "#"[0-9]*": "*|"#"[0-9]*":")
          num="${subj%%:*}"; num="${num#\#}"
          case "$num" in *[!0-9]*|"") continue ;; esac
          recs="${recs}${num}	${sha7}	${subj}
"
          if ! printf '%s\n' "$nums" | grep -Fxq -- "$num"; then
            nums="$nums
$num"
          fi
          ;;
      esac
    done < <(git rev-list --reverse "$base..HEAD" 2>/dev/null)
  fi

  if [[ -z "$base" ]]; then
    afkreport_banner "■ RUN END — issue attribution unavailable · sync outcome unknown (run base unavailable)" "$log"
    return 0
  fi

  if [[ "$count" -eq 0 ]]; then
    if afkreport_has_staged "$hostbranch"; then
      afkreport_emit_staged "$hostbranch" "$log"
      return 0
    fi
    afkreport_banner "■ RUN END — issue attribution unavailable · sync outcome: nothing to sync (no agent commits reached $hostbranch)" "$log"
    return 0
  fi

  while IFS= read -r n; do
    [[ -n "$n" ]] || continue
    state="$(afkreport_tracker_state "$n")"
    states="${states}${n}	${state}
"
    clist="$(printf '%s' "$recs" | awk -F'	' -v n="$n" '$1 == n { if (out != "") out = out ", "; out = out $2 " \"" $3 "\"" } END { print out }')"
    k="$(printf '%s' "$recs" | awk -F'\t' -v n="$n" '$1 == n' | grep -c . || true)"
    [[ "$k" -eq 1 ]] && word="commit" || word="commits"
    if [[ "$state" == "closed" ]]; then
      afkreport_banner "✔ ISSUE #$n closed on merge — $k $word synced to $hostbranch · tracker state: closed · $clist" "$log"
    elif [[ "$state" == "still open" ]]; then
      afkreport_banner "⚠ ISSUE #$n NOT CLOSED — $k $word synced to $hostbranch but the tracker still shows it open; the push-straggler check closes it after the next landing · $clist" "$log"
    else
      afkreport_banner "✔ ISSUE #$n synced to $hostbranch — $k $word · tracker state: $state (closure rides the push-straggler check) · $clist" "$log"
    fi
  done <<<"$nums"

  while IFS= read -r n; do
    [[ -n "$n" ]] || continue
    state="$(printf '%s' "$states" | awk -F'	' -v n="$n" '$1 == n { print $2; exit }')"
    if [[ "$state" == "still open" ]]; then
      item="#$n (still open → blocked)"
    else
      item="#$n"
    fi
    if [[ -z "$items" ]]; then items="$item"; else items="$items, $item"; fi
  done <<<"$nums"

  if [[ -n "$nums" ]]; then
    n="$(printf '%s' "$nums" | grep -c . || true)"
    [[ "$n" -eq 1 ]] && word="issue" || word="issues"
    [[ "$count" -eq 1 ]] && cword="commit" || cword="commits"
    afkreport_banner "■ RUN END — $n $word touched: $items · $count $cword synced to $hostbranch" "$log"
  else
    [[ "$count" -eq 1 ]] && cword="commit" || cword="commits"
    afkreport_banner "■ RUN END — issue attribution unavailable (no \"#<n>:\" commit subjects in the synced work) · $count $cword synced to $hostbranch" "$log"
  fi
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

afkreport_reconcile() {
  local curhost="$1" log="$2" key value branch="" host="" tip="" count="" ref note sha7 cherry_out
  [[ -f $AFKREPORT_MARKER ]] || return 0
  while read -r key value; do
    case "$key" in
      branch) branch="$value" ;;
      host)   host="$value" ;;
      tip)    tip="$value" ;;
      count)  count="$value" ;;
    esac
  done < "$AFKREPORT_MARKER" 2>/dev/null || true
  if [[ ! "$tip" =~ ^[0-9a-f]{40}$ || -z "$branch" || -z "$host" || ! "$count" =~ ^[0-9]+$ ]]; then
    rm -f "$AFKREPORT_MARKER" 2>/dev/null || true
    return 0
  fi
  ref="$host"
  if ! git rev-parse -q --verify "$ref" >/dev/null 2>&1; then
    ref="$curhost"
    if [[ -z "$ref" ]] || ! git rev-parse -q --verify "$ref" >/dev/null 2>&1; then
      return 0
    fi
  fi
  if git merge-base --is-ancestor "$tip" "$ref" >/dev/null 2>&1; then
    sha7="$(git rev-parse --short "$tip" 2>/dev/null)" || sha7="${tip:0:7}"
    note="prior run's staged commits (tip $sha7, $count commit(s)) are reachable from $ref — refusal record reconciled."
    afkreport_reconcile_note "$note" "$log"
    rm -f "$AFKREPORT_MARKER" 2>/dev/null || true
    return 0
  fi
  if git rev-parse -q --verify "$branch" >/dev/null 2>&1; then
    return 0
  fi
  if git rev-parse -q --verify "$tip^{commit}" >/dev/null 2>&1; then
    cherry_out="$(git cherry "$ref" "$tip" 2>/dev/null)" || cherry_out=""
    if [[ -n "$cherry_out" && "$(printf '%s\n' "$cherry_out" | grep -c '^+' || true)" -eq 0 ]]; then
      sha7="$(git rev-parse --short "$tip" 2>/dev/null)" || sha7="${tip:0:7}"
      note="prior run's staged commits (tip $sha7, $count commit(s)) are reachable from $ref — refusal record reconciled."
      afkreport_reconcile_note "$note" "$log"
      rm -f "$AFKREPORT_MARKER" 2>/dev/null || true
      return 0
    fi
  fi
  note="prior run's staged work is gone — branch deleted, not merged."
  afkreport_reconcile_note "$note" "$log"
  rm -f "$AFKREPORT_MARKER" 2>/dev/null || true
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
  local sha sha7 subj num recs="" nums="" n k word word2 clist state
  local count=0 items_n
  afkreport_refusal_record "$branch" "$hostbranch"
  while IFS= read -r sha; do
    [[ -n "$sha" ]] || continue
    count=$((count + 1))
    subj="$(git show -s --format=%s "$sha" 2>/dev/null)" || subj=""
    sha7="$(git rev-parse --short "$sha" 2>/dev/null)" || sha7="${sha:0:7}"
    case "$subj" in
      "#"[0-9]*": "*|"#"[0-9]*":")
        num="${subj%%:*}"; num="${num#\#}"
        case "$num" in *[!0-9]*|"") continue ;; esac
        recs="${recs}${num}	${sha7}	${subj}
"
        if ! printf '%s
' "$nums" | grep -Fxq -- "$num"; then
          nums="$nums
$num"
        fi
        ;;
    esac
  done < <(git rev-list --reverse "$hostbranch..$branch" 2>/dev/null)
  while IFS= read -r n; do
    [[ -n "$n" ]] || continue
    state="$(afkreport_tracker_state "$n")"
    clist="$(printf '%s' "$recs" | awk -F'	' -v n="$n" '$1 == n { if (out != "") out = out ", "; out = out $2 " \"" $3 "\"" } END { print out }')"
    k="$(printf '%s' "$recs" | awk -F'	' -v n="$n" '$1 == n' | grep -c . || true)"
    [[ "$k" -eq 1 ]] && word="commit" || word="commits"
    afkreport_banner "◆ ISSUE #$n staged — $k $word on $branch, not yet merged into $hostbranch · tracker state: $state · $clist" "$log"
  done <<<"$nums"
  if [[ -n "$nums" ]]; then
    items_n="$(printf '%s' "$nums" | grep -c . || true)"
    [[ "$items_n" -eq 1 ]] && word="issue" || word="issues"
    [[ "$count" -eq 1 ]] && word2="commit" || word2="commits"
    afkreport_banner "■ RUN END — sync refused: $items_n $word staged on $branch ($count $word2, recovery guide above) — nothing reached $hostbranch yet" "$log"
  else
    [[ "$count" -eq 1 ]] && word2="commit" || word2="commits"
    afkreport_banner "■ RUN END — sync refused: $count $word2 staged on $branch (no \"#<n>:\" subjects; recovery guide above) — nothing reached $hostbranch yet" "$log"
  fi
  return 0
}

afkreport_sync_failed() {
  afkreport_banner "■ RUN END — sync failed: nothing reached ${2:-HEAD} · issue attribution unavailable · agent branch preserved: $1 (recovery guide on the terminal)" "$3"
  return 0
}
