# interactiveslice.sh — the installer's interactive-scaffold phase (slice ②
# of the installer split, #128; the shape proof was slice ①,
# bin/lib/afkslice.sh). Installer-PRIVATE: never shipped to provisioned
# repos, never in the manifest. Sourced by bin/init-repo.sh alone.
#
# phase_interactive_scaffold
#   One entry function, explicit args in: none — the phase's inputs are the
#   host config globals (below) and the shared models.json the caller
#   already staged (a second phase_models_file call here would re-run the
#   report on its own output; ADR-0007: no build verdict exists). The
#   scaffold is pure generation.
#   Config globals in: SCRIPT_DIR, MODEL_REF, THINKING, IMAGE,
#     PK_REQUIRED_LIST, NPM_EXTENSIONS, LOOSE_EXTENSIONS, PI_CONFIG_FILES,
#     HOME (host pi config source: ~/.pi/agent).
#   Host helpers consumed, NOT defined here (the caller provides them, as
#     before): die, info, warn; the secret-literal matchers
#     (secret_literal_in / json_apikey_literal_in — secretgate.sh, sourced
#     below). The per-file gate CALLS move with the section; the call site
#     over the generated-file sets (secret_literal_gate) stays installer-side.
#   Artifacts written: .sandcastle/.pi/extensions/* (loose files, refreshed
#     every run; the repo-owned broker fork (#184) and skill-tool shim (#185)
#     are provisioned from the installer checkout when absent — never
#     host-mirrored, never clobbered),
#     .sandcastle/.pi/agent/* (pi context, re-copied),
#     .sandcastle/advisor.json (gated staged copy — refused on a literal-key
#     hit; ADR-0007: MOUNTED at container start, never baked), .sandcastle/
#     Dockerfile + .sandcastle/entrypoint.sh (template renders — the hash
#     inputs are the RENDERED bytes; the entrypoint wrapper is what copies the
#     mounted config into pi's dir), .sandcastle/herdr-{working,broker,
#     ladder}.mjs, .sandcastle/tui.mts (rendered with the derived
#     model/thinking/image + the #91 no-inheritance guard deletes).
#   Verdict buckets set: none — the phase communicates via artifacts and
#     die(); soft outcomes (absent host files, refused advisor.json) are
#     warn()s, never verdicts.
#   Dies on refusal (host die()) — every render_template failure, and any
#     Broken state the scaffold cannot recover from.
#
# Out of bounds (stay installer-side): the interactive .dockerignore hygiene
# + SETUP_ISSUE_TRACKER.md, the models.json generation note, the launcher
# render (slice ③), the shipped-files manifest, the secret_literal_gate call
# site, the build+smoke battery (glued to imagebuild.sh), the done banner.
# Rendered-byte contract: artifacts byte-identical to the pre-split installer
# (test/templategolden.test.mjs pins the tpl renders; test/interactiveslice.
# test.mjs pins the phase's copy/gate/render decisions offline).

# bash 5.2 patsub_replacement opt-out (same as render.sh — this module calls
# render_template and carries ${var//} conventions of its own).
if shopt -u patsub_replacement 2>/dev/null; then :; fi

INTERACTIVESLICE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$INTERACTIVESLICE_DIR/render.sh" || return 1      # render_template
source "$INTERACTIVESLICE_DIR/pimirror.sh" || return 1    # host-version pins (ADR-0010, #153)
source "$INTERACTIVESLICE_DIR/secretgate.sh" || return 1  # per-file secret matchers

# The two repo-owned extension provisioning helpers (called by the phase, in
# position) live OUTSIDE the phase body: each is a self-contained
# provision-when-absent / never-clobber / warn-on-drift decision, and the
# single-function phase was already at its A3 depth budget — the #185 shim
# block would have pushed it over (the gate's own remedy: split the functions,
# not the budget).

# --- 2c-bis) the repo-owned broker fork: provision, then guard -----------------
# herdr-agent-state.ts is repo-owned (the broker's transport fork, spec §2–§3,
# #65) and is deliberately NOT host-synced — see the LOOSE_EXTENSIONS comment:
# herdr's updater writes stock code to ~/.pi/agent/extensions/, and a stock
# copy still parses, still loads, and the sandbox simply never reaches the
# broker. #184: the exclusion alone left fresh repos with NO fork at all —
# nothing else creates one, the guard only fired on a wrong file, and the
# image baked fork-less (herdr agent rows stuck idle; zero state frames; the
# restore leg never re-gated). Every provisioned repo runs the bridge (the
# rendered tui.mts carries it unconditionally), so provisioning here is
# unconditional too. Source of truth is the INSTALLER'S OWN checkout — one
# file, no template copy to drift from upstream (#65 sync duty). An existing
# fork is never clobbered (repo-owned: edits in the repo stay); a stock copy
# is still refused (the silent-clobber tripwire); a byte-drift from the
# installer's copy warns without dying.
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
# skill-tool.ts is repo-owned (#185, the #184 pattern): it registers the
# `skill` tool behind the ported skills' "Call the Skill tool with X"
# phrasing, and is deliberately NOT host-synced (see the LOOSE_EXTENSIONS
# comment) — the repo copy is the source of truth, and a host mirror would
# silently overwrite repo edits. Severity is deliberately SOFTER than the
# fork's: the bridge is unconditional, so a missing fork breaks the herdr
# channel outright, but a missing skill-tool only degrades gracefully — skills
# fall back to loading with `read` — so installer refusal is not required; a
# warn naming the remedy is enough. There is no stock-copy tripwire either:
# nothing ever writes a "stock" skill-tool over the host copy. An existing
# shim is never clobbered (repo-owned: edits in the repo stay); a byte-drift
# from the installer's copy warns without dying.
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

phase_interactive_scaffold() {
  # The interactive Dockerfile target — the render below owns it (the
  # installer defines its own copy for the gate + build legs).
  local DF=".sandcastle/Dockerfile"
# --- 2c) extensions: loose files into .sandcastle/.pi/extensions -----------------
# The repo dir is the source of truth for loose extension files; the image COPYs
# them (build-time baseline) and bin/tui.sh re-syncs them at every container
# start (freshness without a rebuild). npm-packaged extensions can't be file-
# copied (their node_modules deps live in pi's package root) — those are baked
# in the Dockerfile in step 3. Re-runs refresh the listed items without
# touching anything else you may have added to the dir.
EXT_DIR=".sandcastle/.pi/extensions"
mkdir -p "$EXT_DIR"
info "Installing loose extensions into $EXT_DIR (source: ~/.pi/agent/extensions)…"
for item in ${LOOSE_EXTENSIONS[@]+"${LOOSE_EXTENSIONS[@]}"}; do
  src="$HOME/.pi/agent/extensions/$item"
  if [[ -e "$src" ]]; then
    rm -rf "$EXT_DIR/$item"
    # -L dereferences: the host mirrors commonly symlink extensions into a
    # package install (~/.pi/agent/extensions/subagent -> /opt/homebrew/...).
    # Copying the link keeps a path that exists on the host and NOWHERE in the
    # image, so the extension silently fails to load inside the sandbox.
    cp -RL "$src" "$EXT_DIR/$item"
  else
    warn "extension '$item' not found in ~/.pi/agent/extensions — skipped"
  fi
done
find "$EXT_DIR" -name .DS_Store -delete 2>/dev/null || true

# A symlink that survived the copy points outside the build context (or at a
# host-only path) — the image would COPY a dangling link. Fail by name rather
# than shipping an extension that never loads.
DANGLING="$(find "$EXT_DIR" -type l 2>/dev/null)"
[[ -z "$DANGLING" ]] || die "loose extensions contain symlink(s) that cannot survive the image build:
$DANGLING
  They must be real files inside $EXT_DIR (cp -L copies content, not links).
  Re-run after removing the link from ~/.pi/agent/extensions/."

# --- 2c-bis + 2c-ter) repo-owned extensions: provision, then guard -------------
# The broker fork (#184) and the skill-tool shim (#185) are both provisioned
# from the installer's own checkout — never host-mirrored, never clobbered.
# The shared shape and the per-file severity rationale live with the helpers
# above; here they run in scaffold order.
provision_herdr_fork
provision_skill_tool

# --- 2d) pi context: APPEND_SYSTEM.md + AGENTS.md into .sandcastle/.pi/agent -----
# The TUI sandbox should mirror your local agentic setup: your user-scope
# APPEND_SYSTEM.md (appended to the system prompt) and AGENTS.md (agent
# instructions) are copied into the repo and baked into the image at pi user
# scope (/home/agent/.pi/agent/), plus re-synced at every container start
# (same freshness model as the extensions). This is what the scaffold's
# prompt.md did for the AFK loop — that file is AFK-only and removed below.
PI_CFG_DIR=".sandcastle/.pi/agent"
mkdir -p "$PI_CFG_DIR"
info "Copying pi context files into $PI_CFG_DIR (source: ~/.pi/agent)…"
for item in ${PI_CONFIG_FILES[@]+"${PI_CONFIG_FILES[@]}"}; do
  src="$HOME/.pi/agent/$item"
  if [[ -f "$src" ]]; then
    cp -f "$src" "$PI_CFG_DIR/$item"
    # defense-in-depth: these files get baked into the image — refuse to copy
    # anything that looks like a pasted literal API key (warn only: these are
    # prose instructions, so a pattern hit may be legitimate documentation).
    # Word-bounded token matcher (#40): the old unanchored sk-{20} grep
    # matched "risk-" + 20 alphanumerics; boundary-checked prefixes keep the
    # prose, catch the tokens — and now catch the other providers' shapes too.
    if secret_literal_in "$PI_CFG_DIR/$item"; then
      warn "$item looks like it contains a literal API key — check it before building the image!"
    fi
  else
    warn "pi context file '$item' not found in ~/.pi/agent — skipped"
  fi
done

# prompt.md is AFK-OWNED (spec §5): the interactive-slice writer never touches
# it — the AFK step above wrote it (stock init template, only-if-absent), and
# it must survive installer re-runs (it is the user's task description).

# --- 3) Dockerfile — installer-AUTHORED, REWRITTEN EVERY RUN (spec §3) ---------
# No more in-place patching: the whole file is interactive-owned. gh is baked
# via the EXACT stock sandcastle githubcli apt recipe (GITHUB_CLI_TOOLS in
# @ai-hero/sandcastle dist/main.js) so gh releases ride an image rebuild
# instead of a runtime download. Idempotency: identical content → unchanged
# .image-build-hash → no rebuild.
# Advisor staging (ADR-0007): the provisioned copy is mounted at container
# start and copied in by the image's entrypoint wrapper — no COPY in the
# Dockerfile, no hash input. Missing host config → no staged copy (the
# sandbox gets pi-advisor-flow's built-in defaults).
ADV_STAGED=".sandcastle/advisor.json"
if [[ -f "$HOME/.pi/agent/advisor.json" ]]; then
  cp -f "$HOME/.pi/agent/advisor.json" "$ADV_STAGED"
  # Same literal-key check as models.json (both matchers, #62) — advisor.json
  # carries model/effort config only, and must stay secret-free (spec §3).
  if secret_literal_in "$ADV_STAGED" || json_apikey_literal_in "$ADV_STAGED"; then
    rm -f "$ADV_STAGED"
    warn "host advisor.json looks like it contains a secret — NOT staged (the sandbox will not get it)."
  else
    info "advisor.json: copied from host config (no literal-key patterns) — mounted at container start (ADR-0007)."
  fi
else
  rm -f "$ADV_STAGED"
fi
# Untracking migration (ADR-0007), same as models.json in the models-file
# phase: the staged copy is re-copied from the host config every provision.
if git ls-files --error-unmatch "$ADV_STAGED" >/dev/null 2>&1; then
  git rm --cached --quiet "$ADV_STAGED"
  info "$ADV_STAGED untracked (ADR-0007: re-copied from your host config every provision) — commit the untracking."
fi

NPM_LIST=$(printf '"%s" ' ${NPM_EXTENSIONS[@]+"${NPM_EXTENSIONS[@]}"})
# ADR-0010 (#153): the list is pinned to the host's installed versions before
# rendering — the image installs exactly what the host has, so a host-side
# `pi update --extensions` changes the rendered bytes and the hash gate
# (ADR-0007) rebuilds. Unresolvable/absent host installs fall back to the
# bare floating form with a stderr note (pinned render never hard-fails).
NPM_LIST="$(pimirror_decorate_list "$NPM_LIST")"
# #157 (option 3): the provision report states the rule the launch-time drift
# check (bin/tui.sh → pimirror_drift) enforces: the LIST is repo-owned — only
# the versions above mirror the host — so a host-side package add/remove
# between provisions is invisible until the launcher notes it, and syncing
# the image takes an array edit + a re-run, not just a re-run.
info "extension list is repo-owned (NPM_EXTENSIONS in bin/init-repo.sh, ${#NPM_EXTENSIONS[@]} packages) — a host-side pi install/remove is noted at the next launch; syncing the image means editing that array + re-running this installer (rebuild)."
# Render the interactive Dockerfile from its template (#61). The hash inputs
# are the RENDERED bytes — byte-fidelity vs the old heredoc output is pinned
# by test/templategolden.test.mjs (a drift would force an image rebuild).
# ADR-0007: no ADVISOR_BLOCK parameter — config is mounted, not baked.
# ADR-0010: NPM_EXTENSIONS (pinned above) + PI_CLI_PKG are build inputs.
render_template "$DF" "$SCRIPT_DIR/lib/tpl/Dockerfile.tpl" \
  "NPM_EXTENSIONS=$NPM_LIST" \
  "PI_CLI_PKG=$(pimirror_cli_pkg)" \
  || die "template render failed: $DF (bin/lib/tpl/Dockerfile.tpl missing or corrupt?)"
# ADR-0010 render stamp: record which template produced this file — the
# launchers refuse a stale-template render (the re-pin cannot re-render).
pimirror_stamp_append "$DF" Dockerfile.tpl "$PIMIRROR_TPL_SHA_DOCKERFILE"

# Untracking migration (ADR-0010), same pattern as models.json/advisor.json
# (ADR-0007): the rendered Dockerfile is a DERIVED artifact — its pins are
# re-rendered from the host's pi versions at every provision AND every
# launcher launch. A tracked copy would churn M on every host pi update and
# invite hand edits the next render silently clobbers. The template stays
# the committed audit source.
if git ls-files --error-unmatch "$DF" >/dev/null 2>&1; then
  git rm --cached --quiet "$DF"
  info "$DF untracked (ADR-0010: re-rendered from your host pi versions every provision/launch) — commit the untracking."
fi
# Keep the derived artifact out of accidental `git add .` sweeps too (fresh
# provisions never track it; re-provisions get both layers via this merge).
for gl in 'Dockerfile' 'Dockerfile.afk'; do
  grep -qxF "$gl" .sandcastle/.gitignore 2>/dev/null || printf '%s\n' "$gl" >> .sandcastle/.gitignore
done

# Render the entrypoint wrapper from its template (ADR-0007) — the image bakes
# it and it copies the mounted config into /home/agent/.pi/agent/ at container
# start. Content has no placeholders, so the render is a pure copy; it is
# still rendered (not shipped) to keep every .sandcastle payload template-
# derived, like the launchers. The shared render_entrypoint() lives in
# render.sh because the AFK phase needs the SAME file EARLIER (it is a build
# input there — hash + Dockerfile.afk COPY; #159) — one function, so both
# call sites render identical bytes by construction. Idempotent: the re-render
# overwrites with the same bytes (hand edits do not survive a re-run —
# template-derived, like every other .sandcastle payload).
render_entrypoint

# --- 3e) legacy runtime-gh cleanup (--gh-cli mechanism REMOVED, spec §3) -------
# gh is baked into the image now (block above). Strip artifacts older provisions
# left behind; the rewritten Dockerfile already drops the old ENV PATH block.
# main.mts is AFK-owned (spec §5) — stale gh hook lines there stay as-is (the
# hook was non-fatal by design).
if [[ -f .sandcastle/install-gh-cli.sh || -d .sandcastle/.cache/gh ]]; then
  rm -f .sandcastle/install-gh-cli.sh
  rm -rf .sandcastle/.cache/gh
  info "removed legacy runtime-gh artifacts (install-gh-cli.sh, .cache/gh)"
fi
if grep -q '^\.cache/$' .sandcastle/.gitignore 2>/dev/null; then
  GITIGNORE_TMP="$(mktemp)"
  grep -v '^\.cache/$' .sandcastle/.gitignore > "$GITIGNORE_TMP" || true
  mv "$GITIGNORE_TMP" .sandcastle/.gitignore
fi
# --- 4) .env — handled by the .env gate before any docker checks (spec §6) -------

# --- 5) interactive entry (tui.mts) + launcher ----------------------------------
# Re-generated on every run so --model/--thinking changes take effect without a
# rebuild: the image only bakes provider config, never the model choice.
# tui.mts includes the Herdr bridge (issue #20): self-reporting API, gated on
# HERDR_ENV/HERDR_PANE_ID/herdr CLI — inert outside a Herdr pane. The
# bridge's session-freshness detection ships as .sandcastle/herdr-working.mjs
# (issue #43): cwd-independent resolution (M12) + absolute-difference
# freshness (M11), unit-tested offline by test/herdrworking.test.mjs. The
# broker tier (secure-herdr-channel spec §2–§3, build ticket #65) ships as
# .sandcastle/herdr-broker.mjs next to it: the generated tui.mts starts the
# narrow broker in-process before the container boots and imports the
# channel auth from it; unit-tested offline by test/herdrbroker.test.mjs.
# The degraded ladder (spec §5, build ticket #67) ships as
# .sandcastle/herdr-ladder.mjs next to them: the generated tui.mts hands it
# the broker (or its absence — engage signal 3) and it owns the reporting-
# tier state machine (fallback tier, engage signals, quiescent handover,
# recovery rebind); unit-tested offline by test/herdrladder.test.mjs.
info "Writing .sandcastle/tui.mts (model=$MODEL_REF, thinking=$THINKING)…"
render_template .sandcastle/herdr-working.mjs "$SCRIPT_DIR/lib/tpl/herdr-working.mjs.tpl" \
  || die "template render failed: .sandcastle/herdr-working.mjs (bin/lib/tpl/herdr-working.mjs.tpl missing or corrupt?)"
render_template .sandcastle/herdr-broker.mjs "$SCRIPT_DIR/lib/tpl/herdr-broker.mjs.tpl" \
  || die "template render failed: .sandcastle/herdr-broker.mjs (bin/lib/tpl/herdr-broker.mjs.tpl missing or corrupt?)"
render_template .sandcastle/herdr-ladder.mjs "$SCRIPT_DIR/lib/tpl/herdr-ladder.mjs.tpl" \
  || die "template render failed: .sandcastle/herdr-ladder.mjs (bin/lib/tpl/herdr-ladder.mjs.tpl missing or corrupt?)"
# The interactive runner's no-inheritance guards (#91): one delete line per
# derived key + GH_TOKEN + the launcher-scoped TAILSCALE_AUTHKEY (#219 —
# bin/tui.sh requires the .env copy; a host-exported value must never be able
# to fall through), baked at render time — the models.json references and the
# launcher gates agree (asserted by the launchers at every start; the
# installer validated the names at install time). The command substitution
# strips the trailing newline, so GUARD_DELETES lands newline-free.
TUI_GUARD_DELETES="$(for GK in $PK_REQUIRED_LIST GH_TOKEN TAILSCALE_AUTHKEY; do printf 'delete process.env.%s;\n' "$GK"; done)"
render_template .sandcastle/tui.mts "$SCRIPT_DIR/lib/tpl/tui.mts.tpl" \
  "MODEL_REF=$MODEL_REF" "THINKING=$THINKING" "IMAGE=$IMAGE" "GUARD_DELETES=$TUI_GUARD_DELETES" \
  || die "template render failed: .sandcastle/tui.mts (bin/lib/tpl/tui.mts.tpl missing or corrupt?)"
}
