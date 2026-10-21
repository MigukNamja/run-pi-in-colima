# afkslice.sh — the installer's AFK-slice phase (slice ① of the installer
# split, #127). Installer-PRIVATE: never shipped to provisioned repos, never
# in the manifest — the phase-module shape proof for the map's split decision
# (#103). Sourced by bin/init-repo.sh alone (the stock-init prologue, the §6
# gate, the models-file phase and the interactive scaffold stay installer-side
# — out of bounds here).
#
# phase_afk_slice STOCK_SC AFK_TMP
#   One entry function, explicit args in (pk_parse style; caller = the
#   installer's provision_afk_slice after its stock-init run and
#   generate_models_file):
#     STOCK_SC — the stock `sandcastle init` output dir the caller produced
#                (the phase never runs init itself; the §6-gate-coupled stock
#                run — the only init caller — stays in the installer);
#     AFK_TMP  — the caller's scratch dir; removed by the phase on the way
#                out and by every die path.
#   Config globals in: SCRIPT_DIR, IMAGE_AFK, MODEL, MODEL_REF, THINKING,
#     PK_REQUIRED_LIST, TRACKER, SKIP_BUILD. (The root .dockerignore entries
#     are no longer a config global: dockerignore_entries in
#     dockerignore.sh is the single source of truth, #141.)
#   Host helpers consumed, NOT defined here (the caller provides them, as
#     before): die, info, warn, ensure_dockerignore (dockerignore.sh).
#     secret_literal_gate is NOT the caller's: this module sources
#     secretgate.sh for it (#142 — a phase carries the gate it calls, so the
#     module graph has no edge back into bin/init-repo.sh).
#   Artifacts written: .sandcastle/Dockerfile.afk, .sandcastle/main.mts,
#     bin/lib/{envcheck,herdrrelease,imagebuild}.sh (the ship step), prompt.md
#     / SETUP_ISSUE_TRACKER.md copies (only-if-absent), .sandcastle/.gitignore
#     merge, root .dockerignore merge, npm scripts, the "Sandcastle" label
#     (github-issues, best-effort). The bin/afk.sh render moved to the
#     launchers phase (#129).
#   Verdict buckets set: AFK_GUARD_PATS — one "delete process.env.$KEY" line
#     per copied provider's key + GH_TOKEN (the no-inheritance guard patterns,
#     derived from the same parse the parameterization pass consumes; the
#     static shape anchors stay in the phase's verify loop).
#   Dies on refusal (host die()).
#   Build/smoke battery: glued to bin/lib/imagebuild.sh's functions (the
#     deliberate asymmetry — the full battery lives at the installer's call
#     site, i.e. inside this phase — is preserved verbatim).
#
# Dockerfile.afk unification (#127): its source of truth is
# bin/lib/tpl/Dockerfile.afk.tpl, rendered by render_template — the same
# single rendering path as the interactive Dockerfile. Rendered bytes are
# byte-identical to the retired inline sed+heredoc+awk assembly
# (test/afkslice.test.mjs pins the frozen golden; image-input hashes do not
# move). test/parameterize.test.mjs owns the parameterization pass itself
# (bin/lib/parameterize.awk — untouched here).

# bash 5.2 patsub_replacement opt-out (same as render.sh — this module calls
# render_template and carries ${var//} conventions of its own).
if shopt -u patsub_replacement 2>/dev/null; then :; fi

AFKSLICE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$AFKSLICE_DIR/render.sh" || return 1      # render_template (Dockerfile.afk, bin/afk.sh)
source "$AFKSLICE_DIR/pimirror.sh" || return 1    # pi CLI pin (ADR-0010, #153)
source "$AFKSLICE_DIR/imagebuild.sh" || return 1  # the build-if-needed + hash functions
source "$AFKSLICE_DIR/secretgate.sh" || return 1  # secret_literal_gate over the AFK-generated files (#142)

phase_afk_slice() {
  local STOCK_SC="$1" AFK_TMP="$2"
  # --- Dockerfile.afk (spec §4 AFK image): the source of truth is a template
  # file rendered by the SAME single rendering path as the interactive
  # Dockerfile (#127). The inline sed+heredoc+awk assembly and its grep verify
  # are gone; the rendered bytes are byte-identical to what it produced —
  # test/afkslice.test.mjs pins the frozen golden, so the image-input hashes
  # do not move.
  AFK_DF=".sandcastle/Dockerfile.afk"
  # ADR-0010 (#153): the AFK image pins the host's pi CLI version (the AFK
  # image has no package loop — ADR-0003 pruned stock). A host-side
  # `pi update` changes the rendered bytes → the hash gate rebuilds.
  # Unresolvable host versions fall back to the bare floating form loudly.
  render_template "$AFK_DF" "$SCRIPT_DIR/lib/tpl/Dockerfile.afk.tpl" \
    "PI_CLI_PKG=$(pimirror_cli_pkg)" \
    || die "template render failed: $AFK_DF (bin/lib/tpl/Dockerfile.afk.tpl missing or corrupt?)"
  # ADR-0010 render stamp: record which template produced this file — the
  # launcher refuses a stale-template render (the re-pin cannot re-render).
  pimirror_stamp_append "$AFK_DF" Dockerfile.afk.tpl "$PIMIRROR_TPL_SHA_DOCKERFILE_AFK"
  # Untracking migration (ADR-0010), same pattern as the interactive
  # Dockerfile (interactiveslice.sh): the rendered AFK Dockerfile is derived
  # — re-rendered from host state at every provision and afk launch.
  if git ls-files --error-unmatch "$AFK_DF" >/dev/null 2>&1; then
    git rm --cached --quiet "$AFK_DF"
    info "$AFK_DF untracked (ADR-0010: re-rendered from your host pi version every provision/launch) — commit the untracking."
  fi

  # --- main.mts: stock output + the 7-item parameterization pass (the ONLY
  # post-init edit, per ADR-0003). Regenerated every run: installer re-runs
  # reset main.mts to the deterministic stock+pass shape (hand-edits do not
  # survive an installer re-run — keep them in git or re-apply them).
  # The pass program lives in bin/lib/parameterize.awk (extracted verbatim
  # in #34 so tests can drive it offline: test/parameterize.test.mjs).
  cp "$STOCK_SC/main.mts" ".sandcastle/main.mts"
  AFK_MAIN=".sandcastle/main.mts"
  awk -v model="$MODEL" -v model_ref="$MODEL_REF" -v thinking="$THINKING" -v image="$IMAGE_AFK" -v keys="$PK_REQUIRED_LIST" \
    -f "$SCRIPT_DIR/lib/parameterize.awk" "$AFK_MAIN" > "$AFK_MAIN.new" || { rm -rf "$AFK_TMP" "$AFK_MAIN.new"; die "parameterization pass (spec §4 items 1–6) failed — stock main.mts shape unexpected."; }
  mv "$AFK_MAIN.new" "$AFK_MAIN"

  # --- item 7: errored-turn exit guard (#18; mitigates upstream #17). pi exits
  # 0 even when the final model turn errored, so run() would report success
  # for a run that did nothing. Appended after run(): read the LAST assistant
  # message of the captured session; exit 1 on stopReason === "error".
  cat >> "$AFK_MAIN" <<'AFK_GUARD_EOF'

// Errored-turn guard (#18, local mitigation for upstream #17): pi exits 0
// even when the final model turn errored (e.g. 401 from a present-but-invalid
// key), so run() would report success for a run that did nothing. Inspect the
// LAST assistant message of the captured session and exit non-zero when its
// stopReason is "error". Removable once pi fixes print-mode exit semantics.
try {
  const lastIteration = runResult.iterations[runResult.iterations.length - 1];
  const rawSession = lastIteration?.sessionId
    ? await AFK_AGENT.sessionStorage?.readHostSession?.(process.cwd(), lastIteration.sessionId)
    : undefined;
  if (rawSession) {
    const sessionLines = rawSession.trimEnd().split("\n");
    for (let i = sessionLines.length - 1; i >= 0; i--) {
      let entry;
      try { entry = JSON.parse(sessionLines[i]); } catch { continue; }
      if (entry?.type === "message" && entry.message?.role === "assistant") {
        if (entry.message.stopReason === "error") {
          console.error(`AFK guard: final model turn errored (${entry.message.errorMessage ?? "unknown"}) — exiting 1 (see #17/#18).`);
          process.exit(1);
        }
        break;
      }
    }
  }
} catch {
  // The guard must never break a healthy run; diagnostics live in the session log.
}
AFK_GUARD_EOF

  node --experimental-strip-types --check "$AFK_MAIN" \
    || { rm -rf "$AFK_TMP"; die "parameterized main.mts does not parse — refusing."; }
  # Lockstep guard patterns (#91): one delete line per derived key, derived
  # from the same parse output the pass itself consumes — never hardcoded.
  AFK_GUARD_PATS=()
  for GK in $PK_REQUIRED_LIST GH_TOKEN; do AFK_GUARD_PATS+=("delete process.env.$GK"); done
  for PAT in "const runResult = await run(" "const AFK_AGENT = pi(" \
             'entry.message.stopReason === "error"' "maxIterations: 20" \
             'branchStrategy: { type: "merge-to-head" }' \
             "imageName: \"$IMAGE_AFK\", mounts: configMounts" "pi(\"$MODEL_REF:$THINKING\")" \
             'if (!existsSync(".sandcastle/models.json"))' \
             'import { existsSync } from "node:fs";' \
             ${AFK_GUARD_PATS[@]+"${AFK_GUARD_PATS[@]}"}; do
    grep -q "$PAT" "$AFK_MAIN" || { rm -rf "$AFK_TMP"; die "pass verification failed: missing '$PAT' in main.mts"; }
  done

  # --- AFK launcher bin/afk.sh — written EVERY run (like
  # --- bin/tui.sh: regenerated; hand-edits are lost). Generic tooling: parses
  # --- the image tag from main.mts (single source of truth), rebuilds only
  # --- when Dockerfile.afk/models.json changed, then execs main.mts.
  mkdir -p bin
  # bin/lib/envcheck.sh ships next to the launchers (#39): bin/afk.sh sources
  # it for the quote-aware key preflight. Installer-owned, regenerated every
  # run like bin/afk.sh (hand-edits are lost). Same-file guard: on a re-run
  # SCRIPT_DIR IS <repo>/bin, so cp same-file would fail (set -e aborts the
  # run the banner promises is safe) — the -ef test makes it a no-op.
  mkdir -p bin/lib
  [[ "$SCRIPT_DIR/lib/envcheck.sh" -ef bin/lib/envcheck.sh ]] || cp "$SCRIPT_DIR/lib/envcheck.sh" bin/lib/envcheck.sh
  [[ "$SCRIPT_DIR/lib/herdrrelease.sh" -ef bin/lib/herdrrelease.sh ]] || cp "$SCRIPT_DIR/lib/herdrrelease.sh" bin/lib/herdrrelease.sh
  [[ "$SCRIPT_DIR/lib/imagebuild.sh" -ef bin/lib/imagebuild.sh ]] || cp "$SCRIPT_DIR/lib/imagebuild.sh" bin/lib/imagebuild.sh
  [[ "$SCRIPT_DIR/lib/pimirror.sh" -ef bin/lib/pimirror.sh ]] || cp "$SCRIPT_DIR/lib/pimirror.sh" bin/lib/pimirror.sh   # ADR-0010 (#153)
  [[ "$SCRIPT_DIR/lib/nodedeps.sh" -ef bin/lib/nodedeps.sh ]] || cp "$SCRIPT_DIR/lib/nodedeps.sh" bin/lib/nodedeps.sh   # #138 manifest, writer missed until #161
  [[ "$SCRIPT_DIR/lib/afksync.sh" -ef bin/lib/afksync.sh ]] || cp "$SCRIPT_DIR/lib/afksync.sh" bin/lib/afksync.sh   # #162: failed-sync recovery guide (manifest + writer in lockstep — the #161 lesson)
  # The bin/afk.sh render lives in the launchers phase now (slice ③, #129 —
  # one phase renders both launchers and runs the verify loop); the secret-
  # literal gate drops the launcher file-arg accordingly (the launchers phase
  # gates both generated launchers itself).
  #
  # --- secret-literal gate over the AFK-generated files (spec §8)
  secret_literal_gate "$AFK_DF" "$AFK_MAIN" .sandcastle/prompt.md

  # --- prompt.md: copy ONLY if absent — it is the user's task description.
  [[ -f .sandcastle/prompt.md ]] || cp "$STOCK_SC/prompt.md" .sandcastle/prompt.md
  # SETUP_ISSUE_TRACKER.md: stock github-issues writes none; only a custom
  # tracker produces one. Copy only-if-absent (never clobbers the interactive
  # installer's custom variant, §5).
  if [[ -f "$STOCK_SC/SETUP_ISSUE_TRACKER.md" && ! -f .sandcastle/SETUP_ISSUE_TRACKER.md ]]; then
    cp "$STOCK_SC/SETUP_ISSUE_TRACKER.md" .sandcastle/SETUP_ISSUE_TRACKER.md
  fi
  # .gitignore: merge init's extra lines (logs/, worktrees/) — the gate owns
  # this file (write-once lines, idempotent). Dockerfile/Dockerfile.afk join
  # via the interactive slice's ADR-0010 merge (both images' rendered forms
  # are derived artifacts); the duplicate-merge here is for AFK-only paths.
  for gl in 'logs/' 'worktrees/'; do
    grep -qxF "$gl" .sandcastle/.gitignore 2>/dev/null || printf '%s\n' "$gl" >> .sandcastle/.gitignore
  done
  rm -rf "$AFK_TMP"

  # --- Sandcastle label: stock init (run in-repo) would create the
  # "Sandcastle" label the github-issues commands filter on; running init in
  # a scratch dir loses that, so recreate it here — best effort, idempotent.
  if [[ "$TRACKER" == "github-issues" ]]; then
    if gh label create "Sandcastle" --description "Issues for Sandcastle to work on" --color "F9A825" 2>/dev/null; then
      info "created GitHub label 'Sandcastle' (the AFK issue commands filter on it)"
    elif gh label list 2>/dev/null | grep -q '^Sandcastle'; then
      info "GitHub label 'Sandcastle' already exists"
    else
      warn "could not create GitHub label 'Sandcastle' (host gh unauthenticated?) — create it manually or the AFK loop finds no issues"
    fi
  fi

  # --- npm scripts (spec §4 invocation): ensure, idempotently. "afk" is the
  # --- day-2 entry (build-if-needed + run); "sandcastle" the bare stock runner.
  node -e '
    const fs = require("fs");
    const p = JSON.parse(fs.readFileSync("package.json", "utf8"));
    p.scripts = p.scripts || {};
    let changed = false;
    if (!p.scripts.sandcastle) {
      p.scripts.sandcastle = "npx tsx .sandcastle/main.mts";
      changed = true;
      console.log("added npm script: sandcastle");
    }
    if (!p.scripts.afk) {
      p.scripts.afk = "bin/afk.sh";
      changed = true;
      console.log("added npm script: afk");
    }
    if (changed) fs.writeFileSync("package.json", JSON.stringify(p, null, 2) + "\n");
  '

  # --- build context hygiene (issue #35): --dockerfile builds use the REPO
  # ROOT as context — without the exclusions, node_modules/.git AND the
  # .sandcastle/ data set (.env keys, pi-sessions/, logs/, worktrees/,
  # image-hash state) ride to the daemon on every rebuild. MERGE the required
  # entries into any existing file (the old create-only-if-absent behavior
  # skipped user files, silently leaving .sandcastle/.env exposed);
  # user-authored entries are preserved (append-only, exact-line dedupe).
  ROOT_DI_NEW=0
  [[ -f .dockerignore ]] || ROOT_DI_NEW=1
  ensure_dockerignore .dockerignore $(dockerignore_entries root)
  if [[ "$ROOT_DI_NEW" -eq 1 ]]; then
    info "created .dockerignore (repo-root build context for Dockerfile.afk) — commit it"
  fi

  # --- AFK image build (sole build point; run() never builds — spec §4)
  # --- the entrypoint wrapper FIRST (#159): both images bake it and the hash
  # --- below cats it, but its only render lived in the LATER interactive slice —
  # --- fresh installs died here under set -e. Same template there: bytes never move.
  render_entrypoint
  HASH_FILE_AFK=".sandcastle/.image-build-hash-afk"
  # #160: guarded explicitly — the known-fragile substitution: if the hash
  # compute dies, set -e alone would exit near-silent; die names the remedy.
  IMAGE_HASH_AFK="$(image_hash_compute "$AFK_DF" .sandcastle/entrypoint.sh)" \
    || die "AFK image hash compute failed on $AFK_DF + .sandcastle/entrypoint.sh — cannot decide rebuild freshness; re-run bin/init-repo.sh"
  # Config files are NOT hash inputs (ADR-0007): they are mounted at container
  # start and copied in by the image's entrypoint wrapper — a provider or
  # advisor edit never rebuilds the image.
  # pi-state gate (#153): pi floats at BUILD time; the manifest (host pi
  # version; the AFK image bakes no pi-packages) is recorded after a verified
  # build, and a host `pi update` forces a cache-defeating rebuild at the
  # next bin/afk.sh launch.
  PISTATE_AFK=".sandcastle/.pi-state-afk"
  PI_MANIFEST="$(pi_state_manifest "$AFK_DF")"
  PI_DRIFTED=0
  pi_state_fresh "$PISTATE_AFK" "$PI_MANIFEST" || PI_DRIFTED=1
  AFK_INPUTS_CHANGED=0
  [[ -f "$HASH_FILE_AFK" && "$(cat "$HASH_FILE_AFK" 2>/dev/null)" != "$IMAGE_HASH_AFK" ]] && AFK_INPUTS_CHANGED=1
  if [[ "$SKIP_BUILD" -eq 1 ]]; then
    if docker image inspect "$IMAGE_AFK" >/dev/null 2>&1; then
      info "--skip-build: image $IMAGE_AFK exists — skipping build."
      # NOT `[[ x ]] && warn` (#160): false condition = branch's last statement = phase returns 1 = silent set-e death.
      if [[ "$AFK_INPUTS_CHANGED" -eq 1 ]]; then
        warn "Dockerfile.afk/entrypoint.sh changed but --skip-build is set — bin/afk.sh rebuilds before the next AFK run."
      fi
    else
      warn "--skip-build is set and the AFK image $IMAGE_AFK does not exist yet — bin/afk.sh builds it on first launch (build-if-needed), or build now with:
  npx @ai-hero/sandcastle docker build-image --dockerfile .sandcastle/Dockerfile.afk --image-name $IMAGE_AFK"
    fi
  elif image_up_to_date "$IMAGE_AFK" "$HASH_FILE_AFK" "$IMAGE_HASH_AFK" && pi_state_fresh "$PISTATE_AFK" "$PI_MANIFEST"; then
    info "AFK image $IMAGE_AFK is up to date — skipping build."
    info "(Force a rebuild: ./bin/afk.sh --rebuild)"
  else
    FORCE=0
    if [[ "$PI_DRIFTED" -eq 1 ]]; then
      FORCE=1
      info "Host pi state changed since the last build — forcing a cache-defeating rebuild (#153):"
      pi_state_diff "$PISTATE_AFK" "$PI_MANIFEST"
    fi
    info "Building AFK image $IMAGE_AFK (dockerfile: .sandcastle/Dockerfile.afk, context: repo root)…"
    image_build_maybe_forced "$IMAGE_AFK" "$FORCE" .sandcastle/Dockerfile.afk

    # Smoke tests (trimmed for the minimal AFK image: entrypoint, pi, gh,
    # perms). Config is NOT baked (ADR-0007) — the container gets it from the
    # run-time mount via the entrypoint wrapper, so the checks cover the
    # wrapper and the empty config dir only. (No byte-compare: the mount is
    # trusted.)
    info "Smoke test: pi + entrypoint + gh inside $IMAGE_AFK ..."
    docker run --rm --entrypoint sh --user "$(id -u):$(id -g)" -e HOME=/home/agent "$IMAGE_AFK" \
      -c 'test -x /usr/local/bin/sandcastle-entrypoint.sh && test -w /home/agent/.pi/agent && test ! -e /home/agent/.pi/agent/models.json' \
      || die "AFK image check failed (entrypoint wrapper missing, or pi config dir ownership/permissions bug) — inspect:
  docker run --rm --entrypoint sh $IMAGE_AFK -c 'ls -la /usr/local/bin/sandcastle-entrypoint.sh /home/agent/.pi/agent'"
    docker run --rm --entrypoint pi --user "$(id -u):$(id -g)" -e HOME=/home/agent "$IMAGE_AFK" --version \
      || warn "pi --version failed inside the AFK image — inspect manually before the first run."
    docker run --rm --entrypoint sh --user "$(id -u):$(id -g)" -e HOME=/home/agent "$IMAGE_AFK" \
      -c 'test -w /home/agent/.pi/agent && test -w /home/agent/.sandcastle-config' \
      || die "pi config dir NOT writable in the AFK image (ownership bug) — rebuild."
    docker run --rm --entrypoint gh --user "$(id -u):$(id -g)" -e HOME=/home/agent "$IMAGE_AFK" --version >/dev/null \
      || die "gh missing in the AFK image — github-issues cannot work. (Stock ISSUE_TRACKER_TOOLS recipe should bake it.)"
    image_hash_write "$HASH_FILE_AFK" "$IMAGE_HASH_AFK"
    pi_state_write "$PISTATE_AFK" "$PI_MANIFEST"
  fi
}
