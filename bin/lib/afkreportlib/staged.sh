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
