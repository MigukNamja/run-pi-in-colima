afkdoctor_wire_state() {
  local kind="$1" value="$2"
  case "$kind" in
    launchd)
      if afkdoctor_launchd_loaded "$value"; then
        printf '%s\n' "loaded"
      else
        printf '%s\n' "not loaded"
      fi
      ;;
    cron)
      case "$value" in
        \#*) printf '%s\n' "paused" ;;
        *) printf '%s\n' "loaded" ;;
      esac
      ;;
  esac
}

afkdoctor_wire_scan_kind() {
  local kind="$1" fn="$2" value state
  while IFS= read -r value; do
    [[ -n "$value" ]] || continue
    WIRE_N=$((WIRE_N + 1))
    state="$(afkdoctor_wire_state "$kind" "$value")"
    WIRE_MENU="${WIRE_MENU}${WIRE_N}) ${kind} ${value} (${state})"$'\n'
    WIRE_SPECS="${WIRE_SPECS}${kind} ${value}"$'\n'
  done < <("$fn")
}

afkdoctor_wire_candidates() {
  WIRE_N=0
  WIRE_MENU=""
  WIRE_SPECS=""
  afkdoctor_wire_scan_kind launchd afkdoctor_launchd_repo_plists
  afkdoctor_wire_scan_kind cron afkdoctor_cron_repo_all_lines
}

afkdoctor_wire_number() {
  local n="$1"
  n="${n#"${n%%[!0]*}"}"
  printf '%s\n' "${n:-0}"
}

afkdoctor_wire_choose() {
  local n="$1" menu="$2" reply sel
  if [[ $n -eq 0 ]]; then
    afkdoctor_die "nothing to wire — no launchd plist or crontab line names bin/afk.sh — enable the scheduler first (README AFK mode), then re-run: bin/afk-doctor.sh wire."
  fi
  if [[ $n -eq 1 ]]; then
    printf '%s\n' "discovered exactly one AFK scheduler:"
    printf '%s' "$menu"
    WIRE_SEL=1
    return 0
  fi
  printf '%s\n' "discovered more than one AFK scheduler candidate:"
  printf '%s' "$menu"
  printf '%s\n' "wire which one? [1-$n]"
  read -r reply || afkdoctor_die "wire is interactive — run it in a terminal: bin/afk-doctor.sh wire."
  case "$reply" in
    ''|*[!0-9]*) afkdoctor_die "pick 1-$n — re-run: bin/afk-doctor.sh wire." ;;
  esac
  sel="$(afkdoctor_wire_number "$reply")"
  if [[ "$sel" -lt 1 || "$sel" -gt "$n" ]]; then
    afkdoctor_die "pick 1-$n — re-run: bin/afk-doctor.sh wire."
  fi
  WIRE_SEL="$reply"
}

afkdoctor_wire_confirm() {
  local reply
  printf '%s\n' "wire this scheduler into the pin? [y/N]"
  read -r reply || afkdoctor_die "wire is interactive — run it in a terminal: bin/afk-doctor.sh wire."
  case "$reply" in
    y|Y|yes|YES)
      return 0
      ;;
    *)
      printf '%s\n' "aborted — nothing was written — re-run: bin/afk-doctor.sh wire when ready."
      return 1
      ;;
  esac
}

afkdoctor_wire_apply() {
  local specs="$1" sel="$2" pick pick_kind pick_val
  pick="$(printf '%s\n' "$specs" | awk -v idx="$sel" 'NR == idx { print; exit }')"
  pick_kind="${pick%% *}"
  pick_val="${pick#* }"
  if [[ "$pick_kind" == "launchd" ]]; then
    afkdoctor_pin_write launchd "$pick_val" "$(afkdoctor_launchd_plist_for "$pick_val")" ""
  else
    afkdoctor_pin_write cron "" "" "$pick_val"
  fi
  printf '%s\n' "wired: the scheduler pin (0600, $pick_kind) — re-run bin/afk-doctor.sh check to print the line."
}

afkdoctor_cmd_wire() {
  afkdoctor_host_guard
  if [[ "${1:-}" == "--unwire" ]]; then
    afkdoctor_unwire
    return 0
  fi
  if [[ -n "${1:-}" ]]; then
    afkdoctor_die "wire takes no argument other than --unwire — re-run bin/afk-doctor.sh wire."
  fi
  local pin_rc=0
  afkdoctor_pin_read || pin_rc=$?
  if [[ $pin_rc -eq 0 && -z "$AFKDOCTOR_PIN_BAD" && -n "$PIN_KIND" ]] && afkdoctor_pin_current; then
    printf '%s\n' "pin already current ($PIN_KIND) — nothing to wire — re-run bin/afk-doctor.sh check to print the line."
    return 0
  fi
  afkdoctor_wire_candidates
  afkdoctor_wire_choose "$WIRE_N" "$WIRE_MENU"
  if ! afkdoctor_wire_confirm; then
    return 0
  fi
  afkdoctor_wire_apply "$WIRE_SPECS" "$WIRE_SEL"
  afkdoctor_wire_hook
  afkdoctor_runbook
  return 0
}
