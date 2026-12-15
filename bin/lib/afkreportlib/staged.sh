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
    afkreport_banner "◆ ISSUE #$n staged — $k $word, not yet merged" "$log" "on $branch, not yet merged into $hostbranch · tracker state: $state · $clist"
  done <<<"$AFKREPORT_NUMS"
  if [[ -n "$AFKREPORT_NUMS" ]]; then
    items_n="$(printf '%s\n' "$AFKREPORT_NUMS" | awk 'NF { n++ } END { print n+0 }')"
    iword="$(afkreport_plural "$items_n" issue issues)"
    cword="$(afkreport_plural "$count" commit commits)"
    afkreport_banner "■ RUN END — sync refused: $items_n $iword staged ($count $cword)" "$log" "on $branch; nothing reached $hostbranch yet; recovery guide above"
  else
    cword="$(afkreport_plural "$count" commit commits)"
    afkreport_banner "■ RUN END — sync refused: $count $cword staged" "$log" "on $branch, no \"#<n>:\" subjects; nothing reached $hostbranch yet; recovery guide above"
  fi
  return 0
}

afkreport_sync_failed() {
  afkreport_banner "■ RUN END — sync failed: nothing reached the host branch" "$3" "nothing reached ${2:-HEAD}; branch preserved: $1; attribution unavailable; recovery guide on the terminal"
  return 0
}
