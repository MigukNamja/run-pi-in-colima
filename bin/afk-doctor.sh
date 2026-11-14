#!/usr/bin/env bash
set -euo pipefail

AFKDOCTOR_SELF="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$AFKDOCTOR_SELF/.." && pwd)"
cd "$REPO_ROOT"

PIN=.sandcastle/afk-scheduler.pin
LOGDIR=.sandcastle/logs
CACHE=$LOGDIR/afk-doctor.line
PROBE=bin/afk.sh

PIN_KIND=""
PIN_LABEL=""
PIN_PLIST=""
PIN_CRON=""
AFKDOCTOR_PIN_BAD=""

RES_KIND=""
RES_TARGET=""
RES_UNPINNED=0
RES_DOWN=""

PROBE_RC=0
PROBE_TIMED_OUT=0
PROBE_TIMEOUT_S=5
PROBE_OUT=""
PROBE_ERR=""

CACHE_LINE=""

WIRE_N=0
WIRE_MENU=""
WIRE_SPECS=""
WIRE_SEL=0

afkdoctor_die() {
  printf '%s\n' "ERROR: $*" >&2
  exit 2
}

afkdoctor_help() {
  printf '%s\n' \
"bin/afk-doctor.sh — one printed line about the AFK queue, every prompt (issue #355).

usage:
  bin/afk-doctor.sh check            resolve the scheduler, run the launch preflight probe,
                                     print exactly one stdout line; exit 0 OK, 1 DOWN or
                                     BLOCKED, 2 not a scheduler host
  bin/afk-doctor.sh wire             interactive wizard: pin the discovered scheduler, offer the
                                     zsh prompt hook, print the evidence runbook
  bin/afk-doctor.sh wire --unwire    remove the hook block this wizard added (backup is kept)
  bin/afk-doctor.sh -h | --help      this help

check is pin-authoritative: the pin (.sandcastle/afk-scheduler.pin) says which
mechanism owns the queue and discovery is only a cross-check, so a stale pin
degrades to DOWN with a re-wire remedy, never to a false OK. check never
re-enables anything and never runs the scheduler's commands: the remedy in the
line is the owner's job. An OK is cached (AFK_DOCTOR_TTL_SECONDS, default
600s); DOWN and BLOCKED are always re-evaluated. The preflight probe is
bounded (AFK_DOCTOR_PROBE_TIMEOUT, default 5s; a timeout is BLOCKED, a hang
is never a pass)."
}

afkdoctor_now() {
  date +%s
}

afkdoctor_stat_mtime() {
  stat -c %Y "$1" 2>/dev/null || stat -f %m "$1" 2>/dev/null || printf '0\n'
}

afkdoctor_host_guard() {
  if ! command -v launchctl >/dev/null 2>&1 && ! command -v crontab >/dev/null 2>&1; then
    printf '%s\n' "AFK doctor: host-only — no launchctl and no crontab on this machine; the AFK scheduler lives on the macOS host only."
    exit 2
  fi
}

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

afkdoctor_launchd_loaded() {
  command -v launchctl >/dev/null 2>&1 || return 1
  launchctl list 2>/dev/null | awk -v lbl="$1" '$3 == lbl { found = 1 } END { exit found ? 0 : 1 }'
}

afkdoctor_plist_dirs() {
  printf '%s\n' "$HOME/Library/LaunchAgents" "/Library/LaunchAgents" "/Library/LaunchDaemons"
}

afkdoctor_plist_label() {
  local b="${1##*/}"
  printf '%s\n' "${b%.plist}"
}

afkdoctor_repo_plist_files() {
  local dir f
  while IFS= read -r dir; do
    [[ -d "$dir" ]] || continue
    for f in "$dir"/*.plist; do
      [[ -f "$f" ]] || continue
      if grep -qF "$REPO_ROOT/bin/afk.sh" "$f" 2>/dev/null; then
        printf '%s\n' "$f"
      fi
    done
  done < <(afkdoctor_plist_dirs)
}

afkdoctor_launchd_repo_plists() {
  local f
  while IFS= read -r f; do
    afkdoctor_plist_label "$f"
  done < <(afkdoctor_repo_plist_files)
}

afkdoctor_launchd_loaded_candidates() {
  local out="" lbl
  while IFS= read -r lbl; do
    [[ -n "$lbl" ]] || continue
    if afkdoctor_launchd_loaded "$lbl"; then
      if [[ -z "$out" ]]; then out="$lbl"; else out="$out
$lbl"; fi
    fi
  done < <(afkdoctor_launchd_repo_plists)
  printf '%s\n' "$out"
  return 0
}

afkdoctor_launchd_plist_for() {
  local lbl="$1" f
  while IFS= read -r f; do
    if [[ "$(afkdoctor_plist_label "$f")" == "$lbl" ]]; then
      printf '%s\n' "$f"
      return 0
    fi
  done < <(afkdoctor_repo_plist_files)
  return 0
}

afkdoctor_crontab_lines() {
  command -v crontab >/dev/null 2>&1 || return 0
  crontab -l 2>/dev/null || true
  return 0
}

afkdoctor_cron_repo_lines() {
  local line
  while IFS= read -r line; do
    [[ -n "$line" ]] || continue
    case "$line" in \#*) continue ;; esac
    case "$line" in *"$REPO_ROOT/bin/afk.sh"*) printf '%s\n' "$line" ;; esac
  done < <(afkdoctor_crontab_lines)
  return 0
}

afkdoctor_cron_repo_commented_lines() {
  local line
  while IFS= read -r line; do
    case "$line" in \#*) case "$line" in *"$REPO_ROOT/bin/afk.sh"*) printf '%s\n' "$line" ;; esac ;; esac
  done < <(afkdoctor_crontab_lines)
  return 0
}

afkdoctor_cron_repo_all_lines() {
  local line
  while IFS= read -r line; do
    [[ -n "$line" ]] || continue
    case "$line" in *"$REPO_ROOT/bin/afk.sh"*) printf '%s\n' "$line" ;; esac
  done < <(afkdoctor_crontab_lines)
  return 0
}

afkdoctor_cron_exact() {
  local want="$1" line
  while IFS= read -r line; do
    if [[ "$line" == "$want" ]]; then
      printf '%s\n' "$line"
      return 0
    fi
  done < <(afkdoctor_crontab_lines)
  return 1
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
  local tmp
  mkdir -p "$LOGDIR" 2>/dev/null || return 0
  tmp="$CACHE.tmp.$$"
  {
    printf 'state=OK\n'
    printf 'ts=%s\n' "$(afkdoctor_now)"
    printf 'line=%s\n' "$1"
  } > "$tmp" 2>/dev/null || { rm -f "$tmp" 2>/dev/null || true; return 0; }
  mv -f "$tmp" "$CACHE" 2>/dev/null || rm -f "$tmp" 2>/dev/null || true
  return 0
}

afkdoctor_cache_remove() {
  rm -f "$CACHE" 2>/dev/null || true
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

afkdoctor_pin_current() {
  if [[ "$PIN_KIND" == "launchd" ]]; then
    afkdoctor_launchd_loaded "$PIN_LABEL"
  else
    afkdoctor_cron_exact "$PIN_CRON"
  fi
}

afkdoctor_probe_detail() {
  local detail first esc
  esc="$(printf '\033')"
  if printf '%s' "$PROBE_ERR" | grep -q 'ERROR:'; then
    detail="$(printf '%s' "$PROBE_ERR" | sed -n '/ERROR:/,$p' | sed "s/${esc}\[[0-9;]*m//g" | awk '{ if (NR > 1) printf " … "; printf "%s", $0 }')"
    if [[ ${#detail} -gt 200 ]]; then detail="${detail:0:200}…"; fi
    printf '%s\n' "$detail"
    return 0
  fi
  first="$(printf '%s' "$PROBE_ERR" | sed "s/${esc}\[[0-9;]*m//g" | awk 'NF { print; exit }')"
  if [[ -n "$first" ]]; then
    if [[ ${#first} -gt 120 ]]; then first="${first:0:120}…"; fi
    printf '%s\n' "preflight probe failed (rc $PROBE_RC): $first"
  else
    printf '%s\n' "preflight probe failed (rc $PROBE_RC, no ERROR line)"
  fi
}

afkdoctor_probe_reset() {
  PROBE_RC=0; PROBE_TIMED_OUT=0; PROBE_OUT=""; PROBE_ERR=""
}

afkdoctor_probe_limits() {
  local tmo="${AFK_DOCTOR_PROBE_TIMEOUT:-5}"
  case "$tmo" in ''|*[!0-9]*|0) tmo=5 ;; esac
  PROBE_TIMEOUT_S="$tmo"
}

afkdoctor_probe_watchdog() {
  ( sleep "$2" && printf 'timeout\n' > "$3"; kill "$1" 2>/dev/null ) </dev/null >/dev/null 2>&1 &
  printf '%s\n' "$!"
}

afkdoctor_probe_supervise() {
  local pid kpid rc=0
  "$REPO_ROOT/$PROBE" --preflight > "$1" 2> "$2" &
  pid=$!
  kpid="$(afkdoctor_probe_watchdog "$pid" "$PROBE_TIMEOUT_S" "$3")"
  wait "$pid" || rc=$?
  kill "$kpid" 2>/dev/null || true
  wait "$kpid" 2>/dev/null || true
  if [[ $rc -ne 0 ]]; then
    PROBE_RC="$rc"
    if [[ -f "$3" ]]; then PROBE_TIMED_OUT=1; fi
  fi
}

afkdoctor_probe_run() {
  afkdoctor_probe_reset
  afkdoctor_probe_limits
  local out err flag
  out="$(mktemp "${TMPDIR:-/tmp}/afk-doctor-out.XXXXXX")" || return 0
  err="$(mktemp "${TMPDIR:-/tmp}/afk-doctor-err.XXXXXX")" || { rm -f "$out" 2>/dev/null || true; return 0; }
  flag="$out.t"
  rm -f "$flag" 2>/dev/null || true
  afkdoctor_probe_supervise "$out" "$err" "$flag"
  PROBE_OUT="$(cat "$out")"
  PROBE_ERR="$(cat "$err")"
  rm -f "$out" "$err" "$flag" 2>/dev/null || true
  return 0
}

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

afkdoctor_hook_paths() {
  ZSHRC="$HOME/.zshrc"
  ZSHRC_BAK="$HOME/.zshrc.afk-doctor.bak"
}

afkdoctor_hook_block() {
  printf '%s\n' \
    "# afk-doctor #355 — BEGIN (managed by bin/afk-doctor.sh wire; wire --unwire removes this block)" \
    "afk_doctor_prompt() { $AFKDOCTOR_SELF/afk-doctor.sh check }" \
    "precmd_functions+=(afk_doctor_prompt)" \
    "# afk-doctor #355 — END"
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

afkdoctor_unwire() {
  afkdoctor_hook_paths
  if [[ ! -f "$ZSHRC" ]] || ! grep -qF "# afk-doctor #355 — BEGIN" "$ZSHRC"; then
    printf '%s\n' "no afk-doctor hook block in the zshrc — nothing to remove — re-run: bin/afk-doctor.sh wire to add one."
    return 0
  fi
  cp "$ZSHRC" "$ZSHRC_BAK" || afkdoctor_die "backup failed — not touching the zshrc — check permissions, then re-run: bin/afk-doctor.sh wire --unwire."
  awk 'BEGIN { skip = 0 } /# afk-doctor #355 — BEGIN/ { skip = 1; next } /# afk-doctor #355 — END/ { skip = 0; next } skip == 0 { print }' "$ZSHRC" > "$ZSHRC.unwire.$$" && mv -f "$ZSHRC.unwire.$$" "$ZSHRC"
  printf '%s\n' "prompt hook removed — the zshrc is back to its pre-wire content (backup kept) — open a fresh terminal for it to take effect."
}

afkdoctor_runbook() {
  printf '%s\n' \
"evidence runbook — paste one comment per step on ticket #355:" \
"" \
"  bin/afk-doctor.sh check" \
"      expect: AFK QUEUE DOWN — … the line names the exact re-enable command" \
"" \
"  <the re-enable command the DOWN line named>" \
"      expect: the scheduler comes back; nothing else to verify yet" \
"" \
"  bin/afk-doctor.sh check" \
"      expect: AFK queue OK — … preflight passes … (this run writes the OK cache;" \
"      a re-run within the TTL serves the same line verbatim)" \
"" \
"  f=$HOME/.sandcastle-secrets/forwards.env && printf 'ZZPROBE_CANARY=dummy\\n' >> \$f && bin/afk-doctor.sh check && grep -v '^ZZPROBE_CANARY=' \$f > \$f.undo && chmod 600 \$f.undo && mv \$f.undo \$f && bin/afk-doctor.sh check" \
"      expect: AFK QUEUE BLOCKED — … ZZPROBE_CANARY …, then AFK queue OK again" \
"" \
"  open a fresh terminal" \
"      expect: the hook prints the line on every zsh prompt"
}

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

afkdoctor_wire_hook() {
  local reply
  afkdoctor_hook_paths
  if [[ -f "$ZSHRC" ]] && grep -qF "# afk-doctor #355 — BEGIN" "$ZSHRC"; then
    printf '%s\n' "prompt hook already present — leaving it as is."
    return 0
  fi
  printf '%s\n' "Add the zsh prompt hook now? [y/N]"
  read -r reply || reply=""
  case "$reply" in
    y|Y|yes|YES)
      if [[ -f "$ZSHRC" ]]; then
        cp "$ZSHRC" "$ZSHRC_BAK" || afkdoctor_die "backup failed — not touching the zshrc — check permissions, then re-run: bin/afk-doctor.sh wire."
        printf '%s\n' "backed up the zshrc (kept while wired)."
      fi
      afkdoctor_hook_block >> "$ZSHRC"
      printf '%s\n' "prompt hook added — every zsh prompt now prints the doctor line."
      ;;
    *)
      printf '%s\n' "prompt hook skipped — re-run: bin/afk-doctor.sh wire to add it later."
      ;;
  esac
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
  afkdoctor_pin_read || true
  if [[ -z "$AFKDOCTOR_PIN_BAD" && -n "$PIN_KIND" ]] && afkdoctor_pin_current; then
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

case "${1:-check}" in
  check)
    afkdoctor_cmd_check "${@:2}"
    ;;
  wire)
    afkdoctor_cmd_wire "${2:-}"
    ;;
  -h|--help|help)
    afkdoctor_help
    ;;
  *)
    afkdoctor_die "unknown command '${1:-}' — re-run bin/afk-doctor.sh --help for the usage."
    ;;
esac
