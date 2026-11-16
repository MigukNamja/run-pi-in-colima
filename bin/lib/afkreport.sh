
AFKREPORT_RULE=""
_afkreport_rule_init() {
  local i
  for ((i = 0; i < 55; i++)); do AFKREPORT_RULE="${AFKREPORT_RULE}━"; done
  return 0
}
_afkreport_rule_init
AFKREPORT_MARKER=.sandcastle/last-sync-refused

afkreport_pin_base() {
  AFKREPORT_BASE="$(git rev-parse HEAD 2>/dev/null)" || AFKREPORT_BASE=""
  AFKREPORT_HOSTBRANCH="$(git rev-parse --abbrev-ref HEAD 2>/dev/null)" || AFKREPORT_HOSTBRANCH=""
  return 0
}

afkreport_emit() {
  local base="$1" hostbranch="${2:-HEAD}" log="$3"
  if [[ -z "$base" ]]; then
    afkreport_banner "■ RUN END — issue attribution unavailable · sync outcome unknown (run base unavailable)" "$log"
    return 0
  fi
  afkreport_scan_attribution "$base..HEAD"
  if [[ "$AFKREPORT_COUNT" -eq 0 ]]; then
    if afkreport_has_staged "$hostbranch"; then
      afkreport_emit_staged "$hostbranch" "$log"
      return 0
    fi
    afkreport_banner "■ RUN END — issue attribution unavailable · sync outcome: nothing to sync (no agent commits reached $hostbranch)" "$log"
    return 0
  fi
  afkreport_issue_banners "$hostbranch" "$log"
  afkreport_summary "$hostbranch" "$log"
  return 0
}

AFKREPORT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$AFKREPORT_DIR/afkreportlib/banner.sh" || return 1
source "$AFKREPORT_DIR/afkreportlib/tracker.sh" || return 1
source "$AFKREPORT_DIR/afkreportlib/attribution.sh" || return 1
source "$AFKREPORT_DIR/afkreportlib/reconcile.sh" || return 1
source "$AFKREPORT_DIR/afkreportlib/staged.sh" || return 1
