
ERRTRAP_INSTALLED=0
ERRTRAP_PHASE=""
ERRTRAP_LAST_INFO=""
errtrap_script=""

errtrap_record() {
  [[ "$ERRTRAP_INSTALLED" -eq 1 ]] || return 0
  ERRTRAP_LAST_INFO="$*"
  return 0
}

errtrap_phase() {
  ERRTRAP_PHASE="$*"
  return 0
}

errtrap_on_err() {
  local st="$1" line="$2"
  if [[ "${BASH_SUBSHELL:-0}" -gt 0 ]]; then
    exit "$st"
  fi
  printf '%s\n' "ERROR: installer step failed (status ${st}) at ${errtrap_script}:${line}" >&2
  if [[ -n "$ERRTRAP_PHASE" ]]; then
    printf '%s\n' "    phase: ${ERRTRAP_PHASE}" >&2
  fi
  if [[ -n "$ERRTRAP_LAST_INFO" ]]; then
    printf '%s\n' "    last step: ${ERRTRAP_LAST_INFO}" >&2
  fi
  printf '%s\n' "    re-run bin/init-repo.sh — it is idempotent; if this repeats, fix the underlying issue first." >&2
  exit "$st"
}

errtrap_install() {
  set -E
  errtrap_script="${BASH_SOURCE[1]##*/}"
  trap 'errtrap_on_err $? $LINENO' ERR
  ERRTRAP_INSTALLED=1
  return 0
}
