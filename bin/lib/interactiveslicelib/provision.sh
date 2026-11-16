provision_herdr_fork() {
  FORK_REL="$EXT_DIR/herdr-agent-state.ts"
  FORK_SRC="$SCRIPT_DIR/../.sandcastle/.pi/extensions/herdr-agent-state.ts"
  if [[ ! -f "$FORK_REL" ]]; then
    if [[ ! -f "$FORK_SRC" ]]; then
      die "the installer checkout has no fork to provision: $FORK_SRC is missing.
    $FORK_REL is the broker's transport layer (spec §2–§3, #65): without it the
    sandbox runs fork-less and never reports a single state frame (herdr agent
    rows stuck idle, the restore leg dead — #184), so this installer refuses to
    provision a repo without it.
    Copy the fork from the run-pi-in-colima checkout into
    $SCRIPT_DIR/../.sandcastle/.pi/extensions/ (it must carry the REPO-OWNED FORK
    review-gate header), then re-run bin/init-repo.sh."
    fi
    cp -f "$FORK_SRC" "$FORK_REL"
    info "Provisioned the repo-owned broker fork into $FORK_REL (from the installer checkout; #184)."
  elif ! grep -q "REPO-OWNED FORK" "$FORK_REL"; then
    die "$FORK_REL is not the repo's fork (a stock herdr copy replaced it).
    That file is the broker's transport layer (spec §2–§3, #65) and must never be
    host-synced: herdr's updater writes stock code to ~/.pi/agent/extensions/.
    Restore the fork:
      git -C \"$PWD\" checkout -- $FORK_REL
    If this repo never committed the fork, copy it from the installer checkout
    instead: cp \"$SCRIPT_DIR/../.sandcastle/.pi/extensions/herdr-agent-state.ts\" \"$FORK_REL\"
    If you edited the host copy on purpose, port the change INTO the fork instead."
  elif [[ -f "$FORK_SRC" ]] && ! cmp -s "$FORK_SRC" "$FORK_REL"; then
    warn "$FORK_REL differs from the installer's fork copy ($FORK_SRC).
    Repo-owned by design — expected if you have customized the fork; a
    deliberate edit stays. If the difference is unintentional (e.g. an upstream
    integration-version bump, #65 sync duty), copy the installer's fork over it
    and re-run bin/init-repo.sh."
  fi
}

# --- 2c-ter) the repo-owned skill-tool shim: provision, then guard -------------
provision_skill_tool() {
  SKILLTOOL_REL="$EXT_DIR/skill-tool.ts"
  SKILLTOOL_SRC="$SCRIPT_DIR/../.sandcastle/.pi/extensions/skill-tool.ts"
  if [[ ! -f "$SKILLTOOL_REL" ]]; then
    if [[ ! -f "$SKILLTOOL_SRC" ]]; then
      warn "the installer checkout has no skill-tool shim to provision: $SKILLTOOL_SRC is missing.
      $SKILLTOOL_REL registers the skill tool the ported skills expect when they
      say \"Call the Skill tool with X\" (#185) — without it those calls dead-end
      into read-tool fallbacks. Copy the shim from the run-pi-in-colima checkout
      into $SCRIPT_DIR/../.sandcastle/.pi/extensions/ (it must carry the
      REPO-OWNED SKILL-TOOL SHIM header), then re-run bin/init-repo.sh."
    else
      cp -f "$SKILLTOOL_SRC" "$SKILLTOOL_REL"
      info "Provisioned the repo-owned skill-tool shim into $SKILLTOOL_REL (from the installer checkout; #185)."
    fi
  elif [[ -f "$SKILLTOOL_SRC" ]] && ! cmp -s "$SKILLTOOL_SRC" "$SKILLTOOL_REL"; then
    warn "$SKILLTOOL_REL differs from the installer's skill-tool copy ($SKILLTOOL_SRC).
      Repo-owned by design — expected if you have customized the shim; a
      deliberate edit stays. If the difference is unintentional, copy the
      installer's shim over it and re-run bin/init-repo.sh."
  fi
}

# --- 2c-quater) the repo-owned prompt-history.ts + subagent/ pair: provision, then guard ---
provision_repo_ext_missing() {
  local item="$1" rel="$2" src="$3"
  if [[ ! -e "$src" ]]; then
    warn "the installer checkout has no $item to provision: $src is missing.
      $rel is repo-owned (git-tracked; a host mirror would overwrite it on
      every provisioning run, #374) and the sandbox degrades without it — no
      prompt history / no subagent / no ask_user_question tool (ambiguity
      probes stay plain chat) / no ask_advisor or record_advisor_outcome tool
      and no advisor_invocation_settings section. Copy $item from the
      run-pi-in-colima checkout into $SCRIPT_DIR/../.sandcastle/.pi/extensions/, then re-run bin/init-repo.sh."
  else
    cp -RL "$src" "$rel"
    info "Provisioned the repo-owned $item into $rel (from the installer checkout; #374)."
  fi
}

provision_repo_ext_drift() {
  local src="$1" rel="$2"
  REPO_EXT_DRIFT=""
  if [[ -d "$rel" ]]; then
    REPO_EXT_DRIFT="$(diff -rq "$src" "$rel" 2>&1 | tr '\n' ';')" || return 1
    return 0
  fi
  cmp -s "$src" "$rel"
}

provision_repo_extensions() {
  local item rel src
  for item in prompt-history.ts ask-user-question.ts subagent advisor; do
    rel="$EXT_DIR/$item"
    src="$SCRIPT_DIR/../.sandcastle/.pi/extensions/$item"
    if [[ ! -e "$rel" ]]; then
      provision_repo_ext_missing "$item" "$rel" "$src"
    elif [[ -e "$src" ]] && ! provision_repo_ext_drift "$src" "$rel"; then
      warn "$rel differs from the installer's $item copy ($src).${REPO_EXT_DRIFT:+ Drift: $REPO_EXT_DRIFT}
      Repo-owned by design — expected if you have deliberately customized it;
      a local edit stays. If the difference is unintentional, copy the
      installer's $item over it and re-run bin/init-repo.sh."
    fi
  done
}
