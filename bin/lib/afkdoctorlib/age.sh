afkdoctor_now() {
  date +%s
}

afkdoctor_stat_mtime() {
  stat -c %Y "$1" 2>/dev/null || stat -f %m "$1" 2>/dev/null || printf '0\n'
}

afkdoctor_newest_log_mtime() {
  local newest=0 f m
  for f in $LOGDIR/afk*.log; do
    [[ -f "$f" ]] || continue
    m="$(afkdoctor_stat_mtime "$f")"
    case "$m" in ''|*[!0-9]*) continue ;; esac
    if [[ "$m" -gt "$newest" ]]; then newest="$m"; fi
  done
  printf '%s\n' "$newest"
}

afkdoctor_age_seconds() {
  local age
  age=$(( $(afkdoctor_now) - $1 ))
  if [[ $age -lt 0 ]]; then age=0; fi
  printf '%s\n' "$age"
}

afkdoctor_age_format() {
  local age="$1"
  if [[ $age -lt 60 ]]; then
    printf '<1m\n'
    return 0
  fi
  if [[ $age -lt 3600 ]]; then
    printf '%sm\n' $((age / 60))
    return 0
  fi
  if [[ $age -lt 86400 ]]; then
    printf '%sh\n' $((age / 3600))
    return 0
  fi
  printf '%sd\n' $((age / 86400))
}

afkdoctor_age_text() {
  local newest age
  newest="$(afkdoctor_newest_log_mtime)"
  if [[ $newest -eq 0 ]]; then
    printf 'never\n'
    return 0
  fi
  age="$(afkdoctor_age_seconds "$newest")"
  afkdoctor_age_format "$age"
}

afkdoctor_line() {
  printf '%s | last log %s\n' "$1" "$(afkdoctor_age_text)"
}

afkdoctor_cache_fields() {
  local l state="" ts="" line=""
  while IFS= read -r l; do
    case "$l" in
      state=*) state="${l#state=}" ;;
      ts=*) ts="${l#ts=}" ;;
      line=*) line="${l#line=}" ;;
    esac
  done < "$CACHE"
  printf '%s\t%s\t%s' "$state" "$ts" "$line"
}

afkdoctor_cache_read() {
  CACHE_LINE=""
  [[ -f $CACHE ]] || return 1
  local state ts line
  IFS=$'\t' read -r state ts line <<< "$(afkdoctor_cache_fields)"
  if [[ "$state" != "OK" || -z "$ts" || -z "$line" ]]; then return 1; fi
  case "$ts" in ''|*[!0-9]*) return 1 ;; esac
  local ttl="${AFK_DOCTOR_TTL_SECONDS:-600}"
  case "$ttl" in ''|*[!0-9]*) ttl=600 ;; esac
  local now
  now="$(afkdoctor_now)"
  if [[ $((now - ts)) -ge $ttl ]]; then return 1; fi
  CACHE_LINE="$line"
  return 0
}

afkdoctor_cache_write() {
  local tmp rc=0
  mkdir -p "$LOGDIR" 2>/dev/null || return 0
  tmp="$CACHE.tmp.$$"
  {
    printf 'state=OK\n'
    printf 'ts=%s\n' "$(afkdoctor_now)"
    printf 'line=%s\n' "$1"
  } > "$tmp" 2>/dev/null || rc=$?
  if [[ $rc -ne 0 ]]; then
    rm -f "$tmp"
    printf 'afk-doctor: the OK cache could not be written (rc %s) — the next check re-runs the probe\n' "$rc" >&2
    return 0
  fi
  if ! mv -f "$tmp" "$CACHE" 2>/dev/null; then
    rm -f "$tmp"
    printf 'afk-doctor: the OK cache could not be moved into place — the next check re-runs the probe\n' >&2
  fi
  return 0
}

afkdoctor_cache_remove() {
  rm -f "$CACHE" 2>/dev/null && return 0
  if printf 'state=STALE\n' > "$CACHE" 2>/dev/null; then return 0; fi
  printf 'afk-doctor: the OK cache could not be removed or poisoned — the next check may serve a stale OK line until the file is cleared\n' >&2
  return 0
}

afkdoctor_down() {
  afkdoctor_cache_remove
  afkdoctor_line "AFK QUEUE DOWN — $1"
}

afkdoctor_blocked() {
  afkdoctor_cache_remove
  afkdoctor_line "AFK QUEUE BLOCKED — $1"
}

afkdoctor_ok() {
  local l
  l="$(afkdoctor_line "AFK queue OK — $1")"
  afkdoctor_cache_write "${l%$'\n'}"
  printf '%s\n' "$l"
}
