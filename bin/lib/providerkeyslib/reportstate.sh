source "$PROVIDERKEYS_DIR/providerkeyslib/stale.sh"
pk_report_set() {
  PK_REPORT_KIND="$1" PK_REPORT_TEXT="$2" PK_REPORT_WRITE="${3:-1}" PK_REPORT_CHANGED="${4:-0}"
}

pk_report_set_changed() {
  local old_names="$1" new_names="$2" oneline="$3" added removed
  added="$(comm -13 <(printf '%s\n' "$old_names" | sort) <(printf '%s\n' "$new_names" | sort) | paste -sd ' ' -)"
  removed="$(comm -23 <(printf '%s\n' "$old_names" | sort) <(printf '%s\n' "$new_names" | sort) | paste -sd ' ' -)"
  pk_report_set "set_changed" "models.json: provider set changed — added: ${added:-none}; removed: ${removed:-none} (now: $oneline)
a changed models.json takes effect on the next container launch — no image rebuild needed (config is mounted + copied at start)" 1 1
}

pk_report_classify() {
  local old="$1" new="$2" old_names="$3" new_names="$4" oneline="$5" same_bytes=0 same_names=0
  if [[ -z "$old_names" ]]; then
    pk_report_set "first" "models.json: first copy-all run — $oneline copied verbatim from the host set (no baseline on disk)"
    return 0
  fi
  if cmp -s "$old" "$new"; then same_bytes=1; fi
  if [[ "$old_names" == "$new_names" ]]; then same_names=1; fi
  if [[ "$same_bytes" == "1" ]]; then
    pk_report_set "unchanged" "models.json: unchanged — provider set still $oneline (collapsed; nothing to do)" 0 0
    return 0
  fi
  if [[ "$same_names" == "1" ]]; then
    pk_report_set "content_changed" "models.json: provider set unchanged ($oneline) but content changed — takes effect on the next container launch; no image rebuild needed (config is mounted + copied at start)" 1 1
    return 0
  fi
  pk_report_set_changed "$old_names" "$new_names" "$oneline"
}

pk_report() {
  PK_REPORT_KIND="" PK_REPORT_TEXT="" PK_REPORT_CHANGED=0; PK_REPORT_WRITE=1
  local old="$1" new="$2" old_names="" new_names="" oneline
  if [[ ! -f "$new" ]]; then
    PK_REPORT_TEXT="pk_report: $new does not exist"
    return 3
  fi
  new_names="$(pk_provider_names "$new")" || return 3
  oneline="$(printf '%s' "$new_names" | paste -sd ' ' -)"
  if [[ -n "$old" && -f "$old" ]]; then
    old_names="$(pk_provider_names "$old" 2>/dev/null)" || old_names=""
  fi
  pk_report_classify "$old" "$new" "$old_names" "$new_names" "$oneline"
}
