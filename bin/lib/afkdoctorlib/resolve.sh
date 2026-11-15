afkdoctor_resolve_pinned_launchd() {
  local other first plist
  if afkdoctor_launchd_loaded "$PIN_LABEL"; then
    RES_KIND="launchd"
    RES_TARGET="$PIN_LABEL"
    return 0
  fi
  other="$(afkdoctor_launchd_loaded_candidates)"
  if [[ -n "$other" ]]; then
    first="${other%%$'\n'*}"
    RES_DOWN="pinned $PIN_LABEL not loaded; discovery found $first loaded — re-run: bin/afk-doctor.sh wire to re-point the pin."
    return 1
  fi
  plist="$PIN_PLIST"
  if [[ -z "$plist" ]]; then plist="$(afkdoctor_launchd_plist_for "$PIN_LABEL")"; fi
  if [[ -n "$plist" && -f "$plist" ]]; then
    RES_DOWN="pinned $PIN_LABEL not loaded — resume: launchctl bootstrap gui/\$(id -u) $plist"
    return 1
  fi
  RES_DOWN="pinned $PIN_LABEL not loaded — re-run: bin/afk-doctor.sh wire to re-point the pin."
  return 1
}

afkdoctor_resolve_pinned_cron() {
  local other first line
  if [[ -n "$(afkdoctor_cron_exact "$PIN_CRON")" ]]; then
    line="$(afkdoctor_cron_exact "$PIN_CRON")"
    RES_KIND="cron"
    RES_TARGET="$(printf '%s' "$line" | awk '{printf "%s %s %s %s %s", $1, $2, $3, $4, $5}')"
    return 0
  fi
  other="$(afkdoctor_cron_repo_lines)"
  if [[ -n "$other" ]]; then
    first="${other%%$'\n'*}"
    RES_DOWN="pinned cron schedule not present; discovery found: $first — re-run: bin/afk-doctor.sh wire to re-point the pin."
    return 1
  fi
  if [[ -n "$(afkdoctor_cron_repo_commented_lines)" ]]; then
    RES_DOWN="pinned cron line commented out — resume: crontab -e"
    return 1
  fi
  RES_DOWN="pinned cron schedule not present — re-run: bin/afk-doctor.sh wire to re-point the pin."
  return 1
}

afkdoctor_resolve_discover() {
  local other line n_ld n_cr names first plist
  other="$(afkdoctor_launchd_loaded_candidates)"
  line="$(afkdoctor_cron_repo_lines)"
  n_ld="$(printf '%s\n' "$other" | awk 'NF { n++ } END { print n + 0 }')"
  n_cr="$(printf '%s\n' "$line" | awk 'NF { n++ } END { print n + 0 }')"
  if [[ $((n_ld + n_cr)) -eq 0 ]]; then
    first="$(afkdoctor_launchd_repo_plists)"
    first="${first%%$'\n'*}"
    plist=""
    if [[ -n "$first" ]]; then plist="$(afkdoctor_launchd_plist_for "$first")"; fi
    if [[ -n "$plist" ]]; then
      RES_DOWN="AFK scheduler not loaded — resume: launchctl bootstrap gui/\$(id -u) $plist"
      return 1
    fi
    if [[ -n "$(afkdoctor_cron_repo_commented_lines)" ]]; then
      RES_DOWN="AFK cron line commented out — resume: crontab -e"
      return 1
    fi
    RES_DOWN="no AFK scheduler found (no launchd plist or crontab line names bin/afk.sh) — enable one (README AFK mode), then re-run: bin/afk-doctor.sh wire."
    return 1
  fi
  if [[ $((n_ld + n_cr)) -gt 1 ]]; then
    names="$other"
    if [[ -n "$line" ]]; then names="$names
$line"; fi
    names="${names//$'\n'/, }"
    RES_DOWN="$((n_ld + n_cr)) loaded AFK schedulers ($names) — refusing to guess — re-run: bin/afk-doctor.sh wire to pin one."
    return 1
  fi
  RES_UNPINNED=1
  if [[ $n_ld -eq 1 ]]; then
    RES_KIND="launchd"
    RES_TARGET="${other%%$'\n'*}"
  else
    RES_KIND="cron"
    RES_TARGET="$(printf '%s' "${line%%$'\n'*}" | awk '{printf "%s %s %s %s %s", $1, $2, $3, $4, $5}')"
  fi
  return 0
}

afkdoctor_resolve() {
  RES_KIND=""; RES_TARGET=""; RES_UNPINNED=0; RES_DOWN=""
  if [[ -n "$PIN_KIND" ]]; then
    if [[ "$PIN_KIND" == "launchd" ]]; then
      afkdoctor_resolve_pinned_launchd
    else
      afkdoctor_resolve_pinned_cron
    fi
    return
  fi
  afkdoctor_resolve_discover
}
