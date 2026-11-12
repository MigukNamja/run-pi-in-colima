
if shopt -u patsub_replacement 2>/dev/null; then :; fi

INTERACTIVESLICE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$INTERACTIVESLICE_DIR/render.sh" || return 1
source "$INTERACTIVESLICE_DIR/pimirror.sh" || return 1
source "$INTERACTIVESLICE_DIR/secretgate.sh" || return 1
source "$INTERACTIVESLICE_DIR/seamcontract.sh" || return 1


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

render_broker_modules() {
  local HERDR_BROKER_MODULE
  local -a HERDR_BROKER_MODULES=(
    herdr-broker.mjs
    herdr-broker-auth.mjs
    herdr-broker-connection.mjs
    herdr-broker-context.mjs
    herdr-broker-inspect.mjs
    herdr-broker-listen.mjs
    herdr-broker-pause.mjs
    herdr-broker-report.mjs
    herdr-broker-request.mjs
    herdr-broker-resume.mjs
    herdr-broker-session-meta.mjs
    herdr-broker-upstream.mjs
    herdr-broker-watchdog.mjs
    herdr-broker-wire.mjs
  )
  for HERDR_BROKER_MODULE in "${HERDR_BROKER_MODULES[@]}"; do
    render_template ".sandcastle/$HERDR_BROKER_MODULE" "$SCRIPT_DIR/../herdr/src/$HERDR_BROKER_MODULE" \
      || return 1
  done
}

phase_interactive_scaffold() {
interactiveslice_install_loose
provision_herdr_fork
provision_skill_tool
provision_repo_extensions
interactiveslice_stage_context
interactiveslice_stage_advisor
interactiveslice_render_dockerfile
interactiveslice_legacy_cleanup
interactiveslice_render_herdr
}

interactiveslice_install_loose() {
EXT_DIR=".sandcastle/.pi/extensions"
mkdir -p "$EXT_DIR"
info "Installing loose extensions into $EXT_DIR (source: ~/.pi/agent/extensions)…"
local item src
for item in ${LOOSE_EXTENSIONS[@]+"${LOOSE_EXTENSIONS[@]}"}; do
  src="$HOME/.pi/agent/extensions/$item"
  if [[ -e "$src" ]]; then
    rm -rf "$EXT_DIR/$item"
    cp -RL "$src" "$EXT_DIR/$item"
  else
    warn "extension '$item' not found in ~/.pi/agent/extensions — skipped"
  fi
done
find "$EXT_DIR" -name .DS_Store -delete 2>/dev/null || true

local DANGLING
DANGLING="$(find "$EXT_DIR" -type l 2>/dev/null)"
[[ -z "$DANGLING" ]] || die "loose extensions contain symlink(s) that cannot survive the image build:
$DANGLING
  They must be real files inside $EXT_DIR (cp -L copies content, not links).
  Re-run after removing the link from ~/.pi/agent/extensions/."
}

interactiveslice_stage_context() {
PI_CFG_DIR=".sandcastle/.pi/agent"
mkdir -p "$PI_CFG_DIR"
info "Copying pi context files into $PI_CFG_DIR (source: ~/.pi/agent)…"
local item src
for item in ${PI_CONFIG_FILES[@]+"${PI_CONFIG_FILES[@]}"}; do
  src="$HOME/.pi/agent/$item"
  if [[ -f "$src" ]]; then
    cp -f "$src" "$PI_CFG_DIR/$item"
    if secret_literal_in "$PI_CFG_DIR/$item"; then
      warn "$item looks like it contains a literal API key — check it before building the image!"
    fi
  else
    warn "pi context file '$item' not found in ~/.pi/agent — skipped"
  fi
done
}

interactiveslice_stage_advisor() {
ADV_STAGED="$(seam_advisor_host_rel)"
ADV_PICK="$(dirname "$(seam_advisor_host_rel)")/advisor.pick.json"
if [[ -f "$ADV_PICK" ]]; then
  if secret_literal_in "$ADV_PICK" || json_apikey_literal_in "$ADV_PICK"; then
    rm -f "$ADV_PICK"
    warn "advisor.pick.json looks like it contains a secret — promotion refused and the pick removed (the host config is untouched)."
  else
    mkdir -p "$HOME/.pi/agent"
    cp -f "$ADV_PICK" "$HOME/.pi/agent/advisor.json"
    rm -f "$ADV_PICK"
    info "advisor.pick.json promoted to the host config — the sandbox picks it up at this start."
  fi
fi
if [[ -f "$HOME/.pi/agent/advisor.json" ]]; then
  cp -f "$HOME/.pi/agent/advisor.json" "$ADV_STAGED"
  if secret_literal_in "$ADV_STAGED" || json_apikey_literal_in "$ADV_STAGED"; then
    rm -f "$ADV_STAGED"
    warn "host advisor.json looks like it contains a secret — NOT staged (the sandbox will not get it)."
  else
    info "advisor.json: copied from host config (no literal-key patterns) — mounted at container start (ADR-0007)."
  fi
else
  rm -f "$ADV_STAGED"
fi
if git ls-files --error-unmatch "$ADV_STAGED" >/dev/null 2>&1; then
  git rm --cached --quiet "$ADV_STAGED"
  info "$ADV_STAGED untracked (ADR-0007: re-copied from your host config every provision) — commit the untracking."
fi
}

interactiveslice_render_dockerfile() {
local DF=".sandcastle/Dockerfile" gl
interactiveslice_render_pipatch
NPM_LIST=$(printf '"%s" ' ${NPM_EXTENSIONS[@]+"${NPM_EXTENSIONS[@]}"})
NPM_LIST="$(pimirror_decorate_list "$NPM_LIST")"
info "extension list is repo-owned (NPM_EXTENSIONS in bin/init-repo.sh, ${#NPM_EXTENSIONS[@]} packages) — a host-side pi install/remove is noted at the next launch; syncing the image means editing that array + re-running this installer (rebuild)."
render_template "$DF" "$SCRIPT_DIR/lib/tpl/Dockerfile.tpl" \
  "NPM_EXTENSIONS=$NPM_LIST" \
  "PI_CLI_PKG=$(pimirror_cli_pkg)" \
  "PROVIDER_KEY_NAMES=${PK_REQUIRED_LIST:-}" \
  "GHFETCH_PRINTF_ARGS=$(render_ghfetch_args "$SCRIPT_DIR/lib/tpl/ghfetch.sh.tpl")" $(seam_dockerfile_render_values) \
  || die "template render failed: $DF (bin/lib/tpl/Dockerfile.tpl missing or corrupt?)"
pimirror_stamp_append "$DF" Dockerfile.tpl "$PIMIRROR_TPL_SHA_DOCKERFILE"

if git ls-files --error-unmatch "$DF" >/dev/null 2>&1; then
  git rm --cached --quiet "$DF"
  info "$DF untracked (ADR-0010: re-rendered from your host pi versions every provision/launch) — commit the untracking."
fi
for gl in 'Dockerfile' 'Dockerfile.afk' '.gitleaks-release-check' '.gitleaks-release-check.lock' '.gitleaks-release-check.tmp.*' 'esbuild-cache/'; do
  grep -qxF "$gl" .sandcastle/.gitignore 2>/dev/null || printf '%s\n' "$gl" >> .sandcastle/.gitignore
done

render_entrypoint $(seam_entrypoint_render_values)
}

interactiveslice_legacy_cleanup() {
if [[ -f .sandcastle/install-gh-cli.sh || -d .sandcastle/.cache/gh ]]; then
  rm -f .sandcastle/install-gh-cli.sh
  rm -rf .sandcastle/.cache/gh
  info "removed legacy runtime-gh artifacts (install-gh-cli.sh, .cache/gh)"
fi
if grep -q '^\.cache/$' .sandcastle/.gitignore 2>/dev/null; then
  local GITIGNORE_TMP
  GITIGNORE_TMP="$(mktemp)"
  grep -v '^\.cache/$' .sandcastle/.gitignore > "$GITIGNORE_TMP" || true
  mv "$GITIGNORE_TMP" .sandcastle/.gitignore
fi
}

interactiveslice_render_herdr() {
info "Writing .sandcastle/tui.mts (model=$MODEL_REF, thinking=$THINKING)…"
render_template .sandcastle/herdr-working.mjs "$SCRIPT_DIR/../herdr/src/herdr-working.mjs" \
  || die "template render failed: .sandcastle/herdr-working.mjs (herdr/src/herdr-working.mjs missing or corrupt?)"
render_broker_modules \
  || die "template render failed: the herdr broker package (one of herdr/src/herdr-broker*.mjs is missing or corrupt?)"
render_template .sandcastle/herdr-ladder.mjs "$SCRIPT_DIR/../herdr/src/herdr-ladder.mjs" \
  || die "template render failed: .sandcastle/herdr-ladder.mjs (herdr/src/herdr-ladder.mjs missing or corrupt?)"
TUI_GUARD_DELETES="$(for GK in $PK_REQUIRED_LIST GH_TOKEN TAILSCALE_AUTHKEY; do printf 'delete process.env.%s;\n' "$GK"; done)"
render_template .sandcastle/tui.mts "$SCRIPT_DIR/../tui-run/src/tui.mts.tpl" \
  "MODEL_REF=$MODEL_REF" "THINKING=$THINKING" "IMAGE=$IMAGE" "GUARD_DELETES=$TUI_GUARD_DELETES" \
  $(seam_tui_render_values) \
  || die "template render failed: .sandcastle/tui.mts (tui-run/src/tui.mts.tpl missing or corrupt?)"
render_vmguard_module
}
interactiveslice_render_pipatch() {
render_template .sandcastle/pipatch.mjs "$SCRIPT_DIR/../tui-run/src/pipatch.mjs" \
  || die "template render failed: .sandcastle/pipatch.mjs (tui-run/src/pipatch.mjs missing or corrupt?)"
}
render_vmguard_module() {
render_template .sandcastle/vmguard.mjs "$SCRIPT_DIR/../vmguard/src/vmguard.mjs" \
  || die "template render failed: .sandcastle/vmguard.mjs (vmguard/src/vmguard.mjs missing or corrupt?)"
}
