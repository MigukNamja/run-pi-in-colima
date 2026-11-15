afkdoctor_pin_reset() {
  PIN_KIND=""; PIN_LABEL=""; PIN_PLIST=""; PIN_CRON=""
}

afkdoctor_pin_apply() {
  case "$1" in
    AFK_SCHEDULER_KIND) PIN_KIND="$2" ;;
    AFK_SCHEDULER_LABEL) PIN_LABEL="$2" ;;
    AFK_SCHEDULER_PLIST) PIN_PLIST="$2" ;;
    AFK_SCHEDULER_CRON_MATCH) PIN_CRON="$2" ;;
    *)
      AFKDOCTOR_PIN_BAD="pin file has unknown key '$1'"
      return 1
      ;;
  esac
}

afkdoctor_pin_scan() {
  local line
  while IFS= read -r line || [[ -n "$line" ]]; do
    case "$line" in ''|\#*) continue ;; esac
    case "$line" in
      *\=*) ;;
      *)
        AFKDOCTOR_PIN_BAD="pin file has a line that is not KEY=VALUE"
        return 1
        ;;
    esac
    afkdoctor_pin_apply "${line%%=*}" "${line#*=}" || return 1
  done < "$PIN"
}

afkdoctor_pin_shape() {
  case "$PIN_KIND" in
    launchd)
      if [[ -z "$PIN_LABEL" ]]; then
        AFKDOCTOR_PIN_BAD="pin says launchd but has no AFK_SCHEDULER_LABEL"
        return 1
      fi
      ;;
    cron)
      if [[ -z "$PIN_CRON" ]]; then
        AFKDOCTOR_PIN_BAD="pin says cron but has no AFK_SCHEDULER_CRON_MATCH"
        return 1
      fi
      ;;
    *)
      AFKDOCTOR_PIN_BAD="pin has unknown AFK_SCHEDULER_KIND '${PIN_KIND:-<empty>}'"
      return 1
      ;;
  esac
}

afkdoctor_pin_read() {
  afkdoctor_pin_reset
  [[ -f $PIN ]] || return 0
  afkdoctor_pin_scan || return 1
  afkdoctor_pin_shape
}

afkdoctor_pin_write() {
  local kind="$1" label="$2" plist="$3" cronmatch="$4" tmp
  if [[ ! -d .sandcastle ]]; then
    afkdoctor_die "the sandbox dir is missing — run bin/init-repo.sh to provision, then re-run: bin/afk-doctor.sh wire."
  fi
  tmp=".sandcastle/.afk-scheduler.pin.tmp.$$"
  {
    printf 'AFK_SCHEDULER_KIND=%s\n' "$kind"
    if [[ -n "$label" ]]; then printf 'AFK_SCHEDULER_LABEL=%s\n' "$label"; fi
    if [[ -n "$plist" ]]; then printf 'AFK_SCHEDULER_PLIST=%s\n' "$plist"; fi
    if [[ -n "$cronmatch" ]]; then printf 'AFK_SCHEDULER_CRON_MATCH=%s\n' "$cronmatch"; fi
  } > "$tmp"
  chmod 600 "$tmp"
  mv -f "$tmp" "$PIN"
}

afkdoctor_pin_current() {
  if [[ "$PIN_KIND" == "launchd" ]]; then
    afkdoctor_launchd_loaded "$PIN_LABEL"
  else
    afkdoctor_cron_exact "$PIN_CRON"
  fi
}
