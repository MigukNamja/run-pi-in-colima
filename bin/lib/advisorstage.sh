ADVISORSTAGE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$ADVISORSTAGE_DIR/secretgate.sh" || return 1
source "$ADVISORSTAGE_DIR/seamcontract.sh" || return 1

advisorstage_pick_promote() {
  if [[ -f "$ADV_PICK" ]]; then
    if secret_literal_in "$ADV_PICK" || json_apikey_literal_in "$ADV_PICK"; then
      rm -f "$ADV_PICK"
      warn "advisor.pick.json looks like it contains a secret — promotion refused and the pick removed (the host config is untouched)."
    else
      mkdir -p "$HOME/.pi/agent" || return 1
      cp -f "$ADV_PICK" "$HOME/.pi/agent/advisor.json" || return 1
      info "advisor.pick.json promoted to the host config — the sandbox picks it up at this start."
    fi
  fi
}

advisorstage_staged_refresh() {
  cp -f "$HOME/.pi/agent/advisor.json" "$ADV_STAGED" || return 1
  if secret_literal_in "$ADV_STAGED" || json_apikey_literal_in "$ADV_STAGED"; then
    rm -f "$ADV_STAGED"
    warn "host advisor.json looks like it contains a secret — NOT staged (the sandbox will not get it)."
  else
    info "advisor.json: copied from host config (no literal-key patterns) — mounted at container start (ADR-0007)."
  fi
  rm -f "$ADV_PICK"
}

advisorstage_promote() {
  local ADV_STAGED ADV_PICK
  ADV_STAGED="$(seam_advisor_host_rel)"
  ADV_PICK="$(seam_advisor_pick_rel)"
  advisorstage_pick_promote || return 1
  if [[ -f "$HOME/.pi/agent/advisor.json" ]]; then
    advisorstage_staged_refresh || return 1
  else
    rm -f "$ADV_STAGED"
  fi
  if git ls-files --error-unmatch "$ADV_STAGED" >/dev/null 2>&1; then
    git rm --cached --quiet "$ADV_STAGED"
    info "$ADV_STAGED untracked (ADR-0007: re-copied from your host config every launch and provision) — commit the untracking."
  fi
}
