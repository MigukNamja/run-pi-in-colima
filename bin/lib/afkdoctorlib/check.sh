afkdoctor_check_args() {
  if [[ $# -gt 0 ]]; then
    afkdoctor_die "check takes no arguments — re-run bin/afk-doctor.sh check."
  fi
}

afkdoctor_check_resolve() {
  local pin_rc=0
  afkdoctor_pin_read || pin_rc=$?
  if [[ $pin_rc -ne 0 || -n "$AFKDOCTOR_PIN_BAD" ]]; then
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
  if [[ -n "${PROBE_SETUP_ERR:-}" ]]; then afkdoctor_blocked "preflight probe setup failed — $PROBE_SETUP_ERR — repair: restore write access or free space under that temp directory, then re-run: bin/afk-doctor.sh check"; return 1; fi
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

afkdoctor_cmd_check_queue() {
  [[ "${1:-}" != hooks ]] || { source "$REPO_ROOT/bin/lib/hookwire.sh"; hookwire_report "$REPO_ROOT"; exit $?; }
  [[ "${1:-}" != worktrees ]] || { afkdoctor_cmd_worktrees; exit $?; }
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
afkdoctor_cmd_worktrees() {
  local line path rc=0
  while IFS= read -r line; do
    path="${line#worktree }"
    [[ "$line" != "worktree "* ]] || stat "$path" >/dev/null 2>&1 || { rc=1; printf '%s\n' "AFK doctor: REPAIR — worktree $path is registered but cannot be statted; run: git worktree repair $path (or restore the directory). Never prune the worktree list: pruning deletes the registration and the strand it carried."; }
  done < <(git worktree list --porcelain 2>/dev/null)
  [[ $rc -ne 0 ]] || printf '%s\n' "AFK doctor: OK — every registered worktree resolves."
  return "$rc"
}

afkdoctor_cmd_check() {
  [[ "${1:-}" != automation-lock ]] || { afkdoctor_cmd_autolock "${@:2}"; exit $?; }
  local rc=0
  afkdoctor_cmd_check_queue "$@" || rc=$?
  [[ $rc -ne 2 ]] || return "$rc"
  afkdoctor_autolock_fold || rc=1
  return "$rc"
}
