afkdoctor_check_args() {
  if [[ $# -gt 0 ]]; then
    afkdoctor_die "check takes no arguments — re-run bin/afk-doctor.sh check."
  fi
}

afkdoctor_check_resolve() {
  afkdoctor_pin_read || true
  if [[ -n "$AFKDOCTOR_PIN_BAD" ]]; then
    afkdoctor_down "invalid pin ($AFKDOCTOR_PIN_BAD) — re-run: bin/afk-doctor.sh wire"
    return 1
  fi
  if ! afkdoctor_resolve; then
    afkdoctor_down "$RES_DOWN"
    return 1
  fi
}

afkdoctor_probe_unavailable() {
  if [[ ! -f $PROBE ]]; then
    printf '%s\n' "probe unavailable: bin/afk.sh missing — run bin/init-repo.sh to provision the launchers."
    return 0
  fi
  if [[ ! -x $PROBE ]]; then
    printf '%s\n' "probe unavailable: bin/afk.sh is not executable — run bin/init-repo.sh to provision the launchers."
  fi
}

afkdoctor_check_target() {
  local head="$RES_KIND:$RES_TARGET"
  if [[ $RES_UNPINNED -eq 1 ]]; then head="$head · unpinned — run: bin/afk-doctor.sh wire"; fi
  printf '%s\n' "$head"
}

afkdoctor_check_report() {
  if [[ $PROBE_RC -eq 0 ]]; then
    afkdoctor_ok "$(afkdoctor_check_target) · preflight passes"
    return 0
  fi
  if [[ $PROBE_TIMED_OUT -eq 1 ]]; then
    afkdoctor_blocked "preflight probe timed out (${PROBE_TIMEOUT_S}s — AFK_DOCTOR_PROBE_TIMEOUT) — preflight did not return in time — re-run: bin/afk-doctor.sh check once the host settles."
    return 1
  fi
  afkdoctor_blocked "$(afkdoctor_probe_detail)"
  return 1
}

afkdoctor_cmd_check() {
  afkdoctor_host_guard
  afkdoctor_check_args "$@"
  if afkdoctor_cache_read; then
    printf '%s\n' "$CACHE_LINE"
    return 0
  fi
  afkdoctor_check_resolve || return 1
  local why
  why="$(afkdoctor_probe_unavailable)"
  if [[ -n "$why" ]]; then
    afkdoctor_blocked "$why"
    return 1
  fi
  afkdoctor_probe_run
  afkdoctor_check_report
}
