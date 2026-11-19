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
      afkreport_banner "✔ ISSUE #$n closed on merge" "$log" "$k $word synced to $hostbranch · tracker state: closed · $clist"
    elif [[ "$state" == "still open" ]]; then
      afkreport_banner "⚠ ISSUE #$n NOT CLOSED — the tracker still shows it open" "$log" "$k $word synced to $hostbranch; the push-straggler check closes it after the next landing · $clist"
    else
      afkreport_banner "✔ ISSUE #$n synced — $k $word" "$log" "to $hostbranch · tracker state: $state (closure rides the push-straggler check) · $clist"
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
    afkreport_banner "■ RUN END — $n $iword touched · $count $cword synced" "$log" "$items · synced to $hostbranch"
  else
    cword="$(afkreport_plural "$count" commit commits)"
    afkreport_banner "■ RUN END — attribution unavailable · $count $cword synced" "$log" "no \"#<n>:\" commit subjects in the synced work · synced to $hostbranch"
  fi
  return 0
}
