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
#     .sandcastle/{afklock,afksync}.mjs (the #218 runtime-module ship step),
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
source "$AFKSLICE_DIR/shipmanifest.sh" || return 1  # shipmanifest_ship — the shipped set's single owner (#152 C1, #59)

# The #198 post-render wiring pass's program, written into $AFK_TMP (see the
# call site in phase_afk_slice for what it does and why). A module function
# rather than an inline heredoc so the phase's loc/function ratio survives
# the ~90-line program (the A3 split remedy) — $AFK_TMP is visible via bash
# dynamic scoping.
afkslice_write_wiring_awk() {
  mkdir -p "$AFK_TMP"
  cat > "$AFK_TMP/wiring.awk" <<'AFK_WIRING_AWK_EOF'
/^import \{ existsSync \} from "node:fs";$/ && !imports_done {
  print
  print "import { resolve } from \"node:path\";"
  print "import { startupGuard } from \"./afklock.mjs\";"
  print "import { endOfRunSync, STAGING_BRANCH } from \"./afksync.mjs\";"
  imports_done=1
  next
}
/^\/\/ Blank template: customize this to build your own orchestration\.$/ && !guard_done {
  print "// #189 launch-time guard: the shared sync preflight (bin/lib/afksync.sh"
  print "// --preflight — the launcher's checks exec'd, ONE definition of dirty/"
  print "// mid-merge/detached/locked, never a TypeScript reimplementation) plus the"
  print "// single-flight lock (.sandcastle/afk.lock — mkdir-atomic, mtime heartbeat,"
  print "// stale takeover) so no second AFK run can sync concurrently — closing the"
  print "// direct-main.mts hole from the 2026-10-22 21:20 incident, where the"
  print "// launcher's preflight was simply skipped. A refusal prints the named repair"
  print "// and exits non-zero; the lock is released on every exit path (exit / SIGINT"
  print "// / SIGTERM traps inside the module) or goes stale and is taken over. The"
  print "// lock blocks only a second AFK run; interactive sessions are policy"
  print "// (AGENTS.md), not something a lock can or should police. Note: afkslice.sh"
  print "// regenerates main.mts on installer re-runs, so this wiring lives in git"
  print "// (pinned by test/afklock.test.mjs) and must be re-applied after a re-render"
  print "// — the same rule the #18 guard already lives under."
  print "await startupGuard({ repoRoot: resolve(import.meta.dirname, \"..\") });"
  print ""
  guard_done=1
  print
  next
}
/^const runResult = await run\(\{$/ && !run_done {
  run_done=1
  print "// #188 branch strategy: sandcastle commits onto afk/staging INSIDE its"
  print "// worktree and never touches the host tree — the host-side merge is ours"
  print "// (endOfRunSync below), so upstream's bare-catch SyncError (stderr"
  print "// swallowed, mattpocock/sandcastle#1053) is never reached."
  print "let runResult;"
  print "try {"
  print "  runResult = await run({"
  inrun=1
  next
}
inrun && /^  branchStrategy: \{ type: "merge-to-head" \},$/ {
  print "    branchStrategy: { type: \"branch\", branch: STAGING_BRANCH },"
  branch_done=1
  next
}
inrun && /^\}\);$/ {
  print "  });"
  print "} catch (err) {"
  print "  // Catch path (#188): run() wraps Effect.runPromise and rethrows, so a"
  print "  // release failure AFTER a successful run rejects and discards the result"
  print "  // (upstream mattpocock/sandcastle#1048). Reconcile from the staging"
  print "  // branch instead: commits ahead of the launcher's pinned base"
  print "  // (AFKREPORT_BASE, exported by the launcher since #188) sync by the same"
  print "  // path — and this path NEVER deletes the branch, success or not: the run"
  print "  // still failed, and the human inspects what survived."
  print "  console.error(`AFK run rejected: ${err?.message ?? err}`);"
  print "  endOfRunSync({ repoRoot: resolve(import.meta.dirname, \"..\"), deleteOnSuccess: false });"
  print "  process.exit(1);"
  print "}"
  inrun=0
  catch_done=1
  next
}
inrun { print "  " $0; next }
{ print }
END {
  missing = ""
  if (!imports_done) missing = missing " imports"
  if (!guard_done) missing = missing " startupGuard"
  if (!run_done) missing = missing " run-line"
  if (!branch_done) missing = missing " branchStrategy"
  if (!catch_done) missing = missing " run-close/catch"
  if (missing != "") {
    print "wiring pass incomplete — post-parameterization main.mts shape drifted; anchors missing:" missing > "/dev/stderr"
    exit 3
  }
}
AFK_WIRING_AWK_EOF
}

# The sync tail appended after the wiring pass: the #18 errored-turn guard,
# DEFERRED — the flag is set in the detection loop, the EXIT waits until
# after the end-of-run sync (an errored turn must still land its commits) —
# plus the end-of-run sync itself: preflight AGAIN, ff-only merge of the
# staging branch, delete only after the merge landed; refusal exits 1.
afkslice_append_sync_tail() {
  cat >> "$AFK_MAIN" <<'AFK_GUARD_EOF'

// Errored-turn guard (#18, local mitigation for upstream #17): pi exits 0
// even when the final model turn errored (e.g. 401 from a present-but-invalid
// key), so run() would report success for a run that did nothing. Inspect the
// LAST assistant message of the captured session; an errored turn sets the
// flag — the EXIT is deferred until after the end-of-run sync (#188: pre-#188
// the merge happened inside run(), so an errored-turn exit still had its
// commits on main; now the sync is ours and must run in every resolve path).
// Removable once pi fixes print-mode exit semantics.
let erroredTurn = false;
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
          console.error(`AFK guard: final model turn errored (${entry.message.errorMessage ?? "unknown"}) — exiting 1 after the sync (see #17/#18).`);
          erroredTurn = true;
        }
        break;
      }
    }
  }
} catch {
  // The guard must never break a healthy run; diagnostics live in the session log.
}

// End-of-run sync (#188): the shared preflight AGAIN (a tree dirtied during
// the run is the incident's exact shape), then `git merge --ff-only
// afk/staging` with stderr captured — never upstream's swallowed SyncError.
// On success the staging branch is deleted, only after the merge landed
// (the #162 ordering); on refusal the failure is classified (dirty /
// mid-merge / locked / detached via the module's own named repair, non-ff
// from the merge's captured stderr) and printed as a compact guide — the
// runner never stashes, resets, or aborts on its own. The run-end report
// itself stays launcher-side (#181: it appends after both tee chains drain,
// which only the launcher can order), reading base..HEAD — it never reads
// the staging branch, so the branch delete here cannot starve it. Evidence
// keys on the REAL ref (afk/staging via rev-parse), never run()'s header
// string (the incident's two-temp-names mismatch).
const syncResult = endOfRunSync({ repoRoot: resolve(import.meta.dirname, ".."), deleteOnSuccess: true });
if (syncResult.outcome === "refused") process.exit(1);
if (erroredTurn) process.exit(1);
AFK_GUARD_EOF
}

# afkslice_ensure_sandcastle_label TRACKER
#   The "Sandcastle" label the github-issues commands filter on. Stock init
#   would create it (run in-repo); running init in a scratch dir loses that,
#   so the provisioning phase recreates it here — best effort, idempotent.
#   Diagnose, don't guess (#216): the old block swallowed stderr on both gh
#   calls and warned "host gh unauthenticated?" — wrong in the field, where
#   gh was authed via a GH_TOKEN-scoped PAT that cannot see the target repo.
#   Existence first via `gh api repos/{owner}/{repo}/labels/Sandcastle` —
#   exact and unpaginated (the old `gh label list | grep` missed past label
#   #30), and NOT `gh label view`: that subcommand is recent gh (absent in
#   2.87.x), `gh api` is stable across every gh. Then create with stderr
#   captured, and the warning names the real error plus the likeliest cause:
#   an exported GH_TOKEN overrides keyring auth (gh precedence) and 404s
#   every call for an out-of-scope repo — with the check that proves it.
afkslice_ensure_sandcastle_label() {
  local tracker="${1:-}" lbl_err
  [[ "$tracker" == "github-issues" ]] || return 0
  if gh api "repos/{owner}/{repo}/labels/Sandcastle" >/dev/null 2>&1; then
    info "GitHub label 'Sandcastle' already exists"
  elif lbl_err="$(gh label create "Sandcastle" --description "Issues for Sandcastle to work on" --color "F9A825" 2>&1)"; then
    info "created GitHub label 'Sandcastle' (the AFK issue commands filter on it)"
  else
    warn "could not create GitHub label 'Sandcastle': $lbl_err"
    warn "create it manually (Issues → Labels, name 'Sandcastle', color F9A825) or the AFK loop finds no issues; if GH_TOKEN is exported in this shell it overrides keyring auth — check with: env -u GH_TOKEN gh label list"
  fi
}

# The AFK runtime modules the #198 wiring imports into every generated
# main.mts (#218): repo-owned static logic with zero per-repo substitutions,
# so they are raw-cp'd from the installer clone's own .sandcastle/ (the
# interactiveslice fork precedent) — NOT template-rendered (a .tpl twin would
# be a second copy that drifts; the tracked copies are the single source of
# truth test/afklock.test.mjs and test/afksyncrunner.test.mjs import directly).
# A second shipped class OUTSIDE SHIPMANIFEST_ENTRIES — that list stays bin/-only
# on purpose (see shipmanifest.sh's cross-note); this list + the import-
# resolution gate below are its enforcement.
AFK_MODULES_SHIPPED=(
  "afklock.mjs"  # the #189 single-flight lock (startupGuard)
  "afksync.mjs"  # the #188 end-of-run sync (endOfRunSync, STAGING_BRANCH)
)

# afkslice_ship_modules — copy the AFK runtime modules from the installer
# clone ($SCRIPT_DIR/../.sandcastle/) into the target repo. Same-file guard:
# on a self-provision re-run the source IS the target and cp same-file would
# fail under set -e (pattern: shipmanifest_ship). A missing source dies loudly
# (pattern: the FORK_SRC die, interactiveslice.sh) — an installer checkout
# that lost its tracked copies must not silently provision a broken repo.
afkslice_ship_modules() {
  local mod src
  for mod in ${AFK_MODULES_SHIPPED[@]+"${AFK_MODULES_SHIPPED[@]}"}; do
    src="$SCRIPT_DIR/../.sandcastle/$mod"
    if [[ ! -f "$src" ]]; then
      die "the installer checkout has no AFK runtime module to provision: $src is missing.
    .sandcastle/$mod is imported by the generated main.mts (#218) — without it
    the first AFK run dies ERR_MODULE_NOT_FOUND before pi even starts. Restore
    the tracked file in the installer checkout, then re-run bin/init-repo.sh."
    fi
    [[ "$src" -ef ".sandcastle/$mod" ]] || cp "$src" ".sandcastle/$mod"
  done
}

# afkslice_verify_main_imports [MAIN] — the #218 class net, the authoritative
# install-time gate: every relative (./ or ../) import specifier in the
# INSTALLED main.mts must resolve against .sandcastle/. The extraction covers
# the import surface's forms — import statements, side-effect imports
# (import "./x.mjs"), export…from, and multi-line imports (their from-clause
# tail matches the second shape) — while path ARGUMENTS (promptFile:
# "./.sandcastle/prompt.md") match neither shape and are correctly ignored.
# Resolution runs against the DESTINATION, never the source: the modules
# exist in the installer clone regardless, so only the installed file proves
# the provision complete. Dies per unresolvable, naming the file and the
# repair (house named-repair discipline). Runs after the ship step, BEFORE
# the image build — the #218 failure surfaced only after build + smoke had
# passed, the most expensive possible diagnosis point.
afkslice_verify_main_imports() {
  local main="${1:-${AFK_MAIN:-.sandcastle/main.mts}}" spec rel
  [[ -f "$main" ]] || die "provisioning incomplete: $main missing after the run (bug in bin/init-repo.sh — please report) — re-run bin/init-repo.sh."
  while IFS= read -r spec; do
    [[ -n "$spec" ]] || continue
    rel="${spec#./}"
    if [[ ! -f ".sandcastle/$rel" ]]; then
      die "provisioning incomplete: $main imports \"$spec\" but .sandcastle/$rel is missing after the run — re-run bin/init-repo.sh to provision."
    fi
  done < <(grep -E "^[[:space:]]*(import|export)[[:space:]]|from[[:space:]]+[\"']" "$main" \
           | grep -oE "['\"]\.\.?/[^'\"]*['\"]" | tr -d "\"'" | sort -u)
}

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

  # --- main.mts: stock output + the 6-item parameterization pass + the
  # #188/#189 post-render wiring (the ONLY post-init edits, per ADR-0003).
  # Regenerated every run: installer re-runs reset main.mts to the
  # deterministic stock+pass+wiring shape (hand-edits do not survive an
  # installer re-run — keep them in git or re-apply them).
  # The pass program lives in bin/lib/parameterize.awk (extracted verbatim
  # in #34 so tests can drive it offline: test/parameterize.test.mjs); the
  # wiring below is the #198 lesson — the #189 guard/#188 sync/#18-deferred
  # shape lived in git only and every regeneration stripped it (6d55f9e). It
  # is applied to the pass output right here, so a re-render reproduces the
  # committed bytes (pinned by test/afkslice.test.mjs's golden,
  # test/afklock.test.mjs and test/afksyncrunner.test.mjs).
  cp "$STOCK_SC/main.mts" ".sandcastle/main.mts"
  AFK_MAIN=".sandcastle/main.mts"
  awk -v model="$MODEL" -v model_ref="$MODEL_REF" -v thinking="$THINKING" -v image="$IMAGE_AFK" -v keys="$PK_REQUIRED_LIST" \
    -f "$SCRIPT_DIR/lib/parameterize.awk" "$AFK_MAIN" > "$AFK_MAIN.new" || { rm -rf "$AFK_TMP" "$AFK_MAIN.new"; die "parameterization pass (spec §4 items 1–6) failed — stock main.mts shape unexpected."; }
  mv "$AFK_MAIN.new" "$AFK_MAIN"

  # --- the #188/#189 post-render wiring (afkslice_write_wiring_awk above):
  # restructures run() into the try/catch reconcile shape (branchStrategy
  # afk/staging — merge-to-head is gone), inserts the startupGuard launch
  # guard before run(), and swaps the old item-7 immediate errored-turn exit
  # for the deferred version (the EXIT moves after the end-of-run sync — an
  # errored turn must still land its commits). Post-render surgery on the
  # pass output, NOT part of parameterize.awk (#34's verbatim extraction
  # stays untouched): the pass keeps emitting the stock-adjacent run() block
  # and this pass rewrites its anchor lines, re-indenting the parameterized
  # interior verbatim. Anchors are verified (exit 3 on drift) exactly like
  # the parameterization pass.
  afkslice_write_wiring_awk
  awk -f "$AFK_TMP/wiring.awk" "$AFK_MAIN" > "$AFK_MAIN.new" \
    || { rm -rf "$AFK_TMP" "$AFK_MAIN.new"; die "wiring pass (#188/#189) failed — post-parameterization main.mts shape unexpected. Check the stock template's shape, then re-run bin/init-repo.sh."; }
  mv "$AFK_MAIN.new" "$AFK_MAIN"

  # --- the sync tail (afkslice_append_sync_tail above): see the function.
  afkslice_append_sync_tail

  node --experimental-strip-types --check "$AFK_MAIN" \
    || { rm -rf "$AFK_TMP"; die "parameterized main.mts does not parse — refusing."; }
  # Lockstep guard patterns (#91): one delete line per derived key, derived
  # from the same parse output the pass itself consumes — never hardcoded.
  AFK_GUARD_PATS=()
  for GK in $PK_REQUIRED_LIST GH_TOKEN; do AFK_GUARD_PATS+=("delete process.env.$GK"); done
  for PAT in "runResult = await run({" "const AFK_AGENT = pi(" \
             'entry.message.stopReason === "error"' "maxIterations: 20" \
             'branchStrategy: { type: "branch", branch: STAGING_BRANCH }' \
             "await startupGuard(" "let erroredTurn = false;" "endOfRunSync(" \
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
  # The shipped lib set is written by ONE call (#152 phase C1, #39): the
  # manifest in bin/lib/shipmanifest.sh owns both the list and the writer, so
  # a new entry is written with no second edit — the #161 class (a manifest
  # entry with no provisioning writer — nodedeps sat unwritten since #138)
  # and its hand-enforced "manifest + writer in lockstep" comments (#153's
  # ADR-0010 line, #162's afksync line) are structurally dead. Same-file
  # guard lives in the module (on a re-run SCRIPT_DIR IS <repo>/bin); the
  # module creates bin/lib itself.
  shipmanifest_ship "$SCRIPT_DIR"
  # --- the AFK runtime modules (#218): the wiring's relative imports ship as
  # --- raw copies from the installer clone (afkslice_ship_modules above),
  # --- then the authoritative install-time gate — every relative import in
  # --- the INSTALLED main.mts must resolve (the #218 class net: an import
  # --- with neither a manifest entry nor a writer can never again reach a
  # --- run; this catches the bug's future siblings, not just two filenames).
  afkslice_ship_modules
  afkslice_verify_main_imports
  # The bin/afk.sh render lives in the launchers phase now (slice ③, #129 —
  # one phase renders both launchers and runs the verify loop); the secret-
  # literal gate drops the launcher file-arg accordingly (the launchers phase
  # gates both generated launchers itself).
  #
  # --- secret-literal gate over the AFK-generated files (spec §8); the #218
  # --- shipped modules join the scan (generic per-file scanner, cheap
  # --- defense-in-depth over the shipped bytes).
  secret_literal_gate "$AFK_DF" "$AFK_MAIN" .sandcastle/afklock.mjs .sandcastle/afksync.mjs .sandcastle/prompt.md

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

  # --- Sandcastle label: best effort, idempotent (#216) — body in the module
  # function above (the phase's A3 loc budget: graphscan A3_depth).
  afkslice_ensure_sandcastle_label "$TRACKER"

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
