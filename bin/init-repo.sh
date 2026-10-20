#!/usr/bin/env bash
#
# init-repo.sh — wire up pi + GreenPT + Sandcastle in ONE git repo, in ONE
# installer run (docs/specs/install-refactor.md; single provisioning, #24):
# one run provisions BOTH slices — the interactive scaffold AND the AFK
# scaffold — writes both launchers, and builds both images. The interactive/
# AFK differentiation does not exist at install time; it is a pure run-time
# choice between the two launchers this script writes:
#
#   bin/tui.sh   interactive slice  pi agent TUI inside the container,
#                                   attached to your real working tree (full
#                                   QoL image: gh, extensions, context files,
#                                   fd/rg/uv)
#   bin/afk.sh   AFK slice          unattended Sandcastle runner (stock
#                                   main.mts loop, minimal image, stock
#                                   github-issues tracker)
#
# Usage:
#   init-repo.sh /path/to/repo [options]
#
# Options:
#   --model <ref>           provider/id (or a bare id unique to one copied
#                           provider) — resolved and validated against the
#                           copied set at install time (#92)
#                           (default: glm-5.3-flash — refused if the set lacks it)
#   --thinking <level>      thinking level                  (default: medium;
#                           off|minimal|low|medium|high|xhigh|max)
#   --issue-tracker <name>  AFK slice tracker passed to stock init
#                           custom|github-issues|beads      (default: github-issues)
#   --template <name>       AFK slice only — sandcastle template passed to
#                           `sandcastle init` (default: blank)
#   --afk                   REMOVED (#24): one run provisions both slices —
#                           re-run without it (the mode choice is bin/tui.sh
#                           vs bin/afk.sh at run time)
#   --clean                 uninstall: remove .sandcastle/ and the devDependencies
#                           this script added (@ai-hero/sandcastle, tsx, zod),
#                           then exit. Also removes the bin/afk.sh + bin/tui.sh
#                           launchers (bin/init-repo.sh itself is kept). Asks for
#                           confirmation (skipped with --yes; non-TTY without
#                           --yes aborts).
#   --yes                   auto-confirm the --clean prompt (does NOT bypass
#                           key validation)
#   --skip-build            scaffold only; skip BOTH image builds (bin/afk.sh
#                           still build-if-needed on first launch)
#
# AFK slice (spec §4, provisioned by EVERY run): stock `sandcastle init`
# output + exactly one 7-item parameterization pass on main.mts
# (thinking-as-model-suffix, maxIterations 20, merge-to-head,
# docker({imageName, mounts}), host-env deletion guard, config-staging guard,
# errored-turn exit guard #18)
# — no other machinery (ADR-0003). Init runs in a scratch dir and its own
# files are copied in: the §6 .env gate creates .sandcastle/ before
# provisioning and stock scaffold refuses when that directory exists, so
# in-repo init is impossible by design (the §4 fallback, made deterministic).
# The AFK image (sandcastle:<repo>-afk) is built from Dockerfile.afk = init's
# Dockerfile + the pi package rename + the config-staging/entrypoint block
# (ADR-0007: config is NOT baked — it is mounted at container start and
# copied in by the image's entrypoint wrapper). The runner is
# `npm run sandcastle` (npx tsx .sandcastle/main.mts); run() never builds
# (spec §4). Day-2 entry: bin/afk.sh — the launcher this installer
# writes — is ONE command: build-if-needed (hash-gated via
# .image-build-hash-afk) then the headless queue run. The installer owns the
# install-time build (both images); the launcher owns the run-time rebuild.
#
# Keys (docs/specs/install-refactor.md §6, copy-all per #91): .sandcastle/.env is the
# ONLY source. The installer writes it once from the canonical template
# (0600, gitignored) and validates it BEFORE provisioning anything: every
# key the copied providers declare (derived from models.json by the parse
# owner) plus GH_TOKEN are required — every provisioning ships the AFK slice
# (github-issues tracker + bin/afk.sh). Host env values are NEVER inherited
# — both runner boundaries delete these vars from the process environment.
#
# What it does (one run, both slices):
#   1. npm-install Sandcastle + tsx + zod as repo devDependencies
#   2. Provision the AFK slice via stock `sandcastle init` (scratch dir):
#        - Dockerfile.afk: init's Dockerfile + the pi package rename + the
#          config-staging/entrypoint block (ADR-0007)
#        - main.mts: init output + the 7-item parameterization pass (§4)
#        - prompt.md (only if absent — it is your task description),
#          SETUP_ISSUE_TRACKER.md (only if init emits one), .gitignore lines,
#          npm scripts (afk / sandcastle), .dockerignore (required
#          context-exclusions MERGED in — user entries preserved, #35)
#        - bin/afk.sh: the launcher (regenerated every run)
#   3. Provision the interactive slice DIRECTLY (stock `init` is NEVER run for
#      it — spec §3, so AFK-owned files are never emitted here):
#        - Dockerfile: gh baked via the exact stock githubcli apt recipe,
#          models.json staging (generated from YOUR host ~/.pi/agent/models.json,
#          minus secrets, mounted at container start — never baked, ADR-0007),
#          advisor.json staging (secret-free, same treatment), fd/ripgrep/uv
#          baked as static musl binaries so containers never do runtime
#          downloads and web_fetch has its Python runner
#        - .pi/ extensions (loose + baked npm list), .pi/agent context files,
#          SETUP_ISSUE_TRACKER.md (custom variant, only if absent)
#        - .sandcastle/.dockerignore (merged — keeps keys/session data out of
#          the .sandcastle/ build context, #35)
#        - .sandcastle/tui.mts (sandcastle interactive() entry: runs the pi TUI
#          inside the container; head strategy bind-mounts THIS working tree,
#          and ~/.agents/skills is mounted read-only so all your pi skills
#          work) and bin/tui.sh (launcher). Re-running with new
#          --model/--thinking rewrites both — no image rebuild needed.
#   4. .sandcastle/.env: the gate creates it from the canonical template with
#      EMPTY values (0600, gitignored) and refuses to provision until the keys
#      are real — run 1 writes the template, run 2 provisions.
#   5. Build BOTH images (sandcastle docker build-image) + smoke-test pi inside
#      each — skipped automatically when an image's inputs (its Dockerfile and
#      the entrypoint script) did not change since the last successful build
#      (tracked via .image-build-hash / .image-build-hash-afk). Config files
#      are NOT build inputs (ADR-0007): a provider/advisor edit takes effect
#      on the next container launch, with no rebuild.
#
#   --clean runs none of the above: it uninstalls instead — removes .sandcastle/
#   (after a confirmation prompt, unless --yes) and the devDependencies this
#   script adds (@ai-hero/sandcastle, tsx, zod), then exits. The built docker
#   image is left in place (a `docker rmi` hint is printed).
#
# Re-running is idempotent: existing .sandcastle files are kept, tui.mts +
# bin/tui.sh and main.mts + bin/afk.sh are regenerated (so new script features
# and --model/--thinking changes apply without a rebuild), Dockerfile blocks
# are upgraded in place, and the re-provisioning report says what happened to
# the provider set (first copy-all run / collapsed / delta + rebuild
# consequence, #93).
#
# Launch afterwards (from the repo):
#   bin/tui.sh               # TUI bound to your working tree
#   bin/tui.sh "some prompt" # start with an initial prompt
#   bin/tui.sh -c            # continue the most recent sandbox session
#   bin/afk.sh               # build-if-needed + headless ticket-queue run
#
set -euo pipefail

BOLD=$'\033[1m'; DIM=$'\033[2m'; RED=$'\033[31m'; GREEN=$'\033[32m'; YELLOW=$'\033[33m'; OFF=$'\033[0m'
info() { printf '%s\n' "${GREEN}==>${OFF} $*"; }
warn() { printf '%s\n' "${YELLOW}WARNING:${OFF} $*" >&2; }
die()  { printf '%s\n' "${RED}ERROR:${OFF} $*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

# Print the leading comment block (the header above) as help text.
usage() { awk 'NR==1 { next } /^#/ { sub(/^# ?/, ""); print; next } { exit }' "$0"; }

MODEL="glm-5.3-flash"
MODEL_EXPLICIT=0          # #93: was --model passed? (removed-provider guard)
THINKING="medium"
TEMPLATE=""               # AFK-slice --template; resolved below (default: blank)
TRACKER=""                # AFK-slice tracker; resolved below (default: github-issues)
SKIP_BUILD=0
CLEAN=0
YES=0

# Extensions installed into the sandbox TUI environment. Rooted in the repo at
# .sandcastle/.pi/extensions (inside the docker build context). Two kinds:
#   - LOOSE_EXTENSIONS: files/dirs copied from the host ~/.pi/agent/extensions
#     and baked into the image (user scope) + re-synced at container start.
#   - NPM_EXTENSIONS: npm pi-packages installed at image build time via
#     `pi install` (their node_modules deps must come from the registry — they
#     cannot be file-copied). The ":dist" suffixes some of these show in pi's
#     UI are the packages' pi.extensions entry subpaths ("./dist"), not part
#     of the install source; declaring them bare (as ~/.pi/agent/settings.json
#     does) loads the same extension.
#
# pi context files mirrored from your host setup (same dual mechanism):
PI_CONFIG_FILES=(
  "APPEND_SYSTEM.md"   # user-scope system-prompt appendix
  "AGENTS.md"          # user-scope agent instructions
)

NPM_EXTENSIONS=(
  "@juicesharp/rpiv-ask-user-question"
  "@shuhaowu/pi-tps-report"
  "pi-advisor-flow"
  "pi-agentsmd"
  "pi-context-tools"
  "pi-web-access"
  "pi-web-fetch"
)
LOOSE_EXTENSIONS=(
  "herdr-agent-state.ts"
  "prompt-history.ts"
  "subagent"
)

REPO=""
# A value-taking flag given as the LAST argument used to crash inside bash —
# "$2: unbound variable" under set -u — instead of a readable error (issue
# #45, M15). Called with the loop's "$@" so $2 is only ever expanded when it
# exists.
need_value() { [[ $# -ge 2 ]] || die "$1 needs a value — run bin/init-repo.sh --help for usage."; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --model)           need_value "$@"; MODEL="$2"; MODEL_EXPLICIT=1; shift 2 ;;
    --thinking)        need_value "$@"; THINKING="$2"; shift 2 ;;
    --template)        need_value "$@"; TEMPLATE="$2"; shift 2 ;;
    --issue-tracker)   need_value "$@"; TRACKER="$2"; shift 2 ;;
    --gh-cli|--greenpt-key|--use-host-key)
                       die "$1 was removed — gh is baked into the image and keys come only from .sandcastle/.env (docs/specs/install-refactor.md)" ;;
    --afk)             die "--afk was removed (#24): one installer run provisions both slices (interactive + AFK) — re-run without it. The mode choice is bin/tui.sh vs bin/afk.sh at run time." ;;
    --skip-build)      SKIP_BUILD=1; shift ;;
    --clean)           CLEAN=1; shift ;;
    --yes)             YES=1; shift ;;
    -h|--help)         usage; exit 0 ;;
    *)                 if [[ -z "$REPO" ]]; then REPO="$1"; shift; else die "Unexpected argument: $1"; fi ;;
  esac
done

[[ -n "$REPO" ]] || { usage; exit 1; }
[[ -d "$REPO" ]] || die "Repo directory not found: $REPO"
REPO="$(cd "$REPO" && pwd)"
[[ -d "$REPO/.git" || -f "$REPO/.git" ]] || die "$REPO is not a git repository."

# Absolute dir of this script, resolved BEFORE any cd below: installer-owned
# helper files ship alongside it (bin/lib/parameterize.awk) and must be found
# regardless of the invocation cwd (advisor review on #34).
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# --- merged-.dockerignore maintenance (issue #35): BOTH build contexts must
# --- exclude keys and agent data, merged into any existing file (never
# --- skipped — a pre-existing user .dockerignore used to leave
# --- .sandcastle/.env exposed; the interactive context had none at all) ------
source "$SCRIPT_DIR/lib/dockerignore.sh"
# --- host-side size collection for the smoke test (issue #36, M3): GNU-first
# --- with the failed first attempt fully discarded (the old BSD-first line
# --- captured a GNU filesystem dump + size concatenated on Linux) ----------
source "$SCRIPT_DIR/lib/statsize.sh"
# --- .env.example rewrite policy (issue #37, M4): canonical header enforced
# --- every run; the issue-tracker block below the marker is user-owned and
# --- preserved across re-runs (spec §6 + the setup doc's edit instruction,
# --- reconciled) --------------------------------------------------------------
source "$SCRIPT_DIR/lib/envexample.sh"
# --- .env secret-value gate helpers (issue #39, M8+M9): quote-aware
# --- placeholder/empty classification shared by the installer gate and the
# --- shipped bin/afk.sh preflight --------------------------------------------
source "$SCRIPT_DIR/lib/envcheck.sh"
# --- the provider parse (issue #90): the single owner of what models.json
# --- declares — required key names, keyless / no-credential buckets and
# --- violations; the gate, the env template and both launcher renders draw
# --- their names from it -------------------------------------------------------------
source "$SCRIPT_DIR/lib/providerkeys.sh"
# --- secret-literal gate matcher (issue #40, M10): word-bounded key shapes
# --- (prose like "risk-12345678" no longer fails provisioning; real keys —
# --- including modern sk-proj/sk-svcacct — still trip it, fail-closed) -----
source "$SCRIPT_DIR/lib/secretgate.sh"
# --- --clean uninstall helpers (issue #41, M5): remove the installer-added
# --- npm scripts + root .dockerignore entries without touching user-authored
# --- content ----------------------------------------------------------------
source "$SCRIPT_DIR/lib/clean.sh"
# --- build-if-needed policy (issue #60): hash/freshness/build/verify used to
# --- be four hand-copied blocks (installer AFK + interactive steps, both
# --- launchers); the launchers source the SHIPPED copy of this module so
# --- installer and launchers can never disagree -----------------------------
source "$SCRIPT_DIR/lib/imagebuild.sh"
# --- template rendering (issue #61): the generated payloads live as template
# --- files in bin/lib/tpl/ (ADR-0004 amendment 2026-10-18) and are rendered
# --- by one function; byte-fidelity vs the old heredoc output is pinned by
# --- test/templategolden.test.mjs -------------------------------------------
source "$SCRIPT_DIR/lib/render.sh"
# Required entries per context (docker reads .dockerignore from the context
# root; patterns are relative to it):
#   - repo root: Dockerfile.afk builds pass --dockerfile → context = cwd, so
#     the .sandcastle/ data set is excluded by path.
#   - .sandcastle/: interactive builds (installer step 6 + bin/tui.sh
#     build-if-needed) use it as the context.
DOCKERIGNORE_ROOT=('node_modules' '.git' '.sandcastle/.env' '.sandcastle/pi-sessions/' '.sandcastle/logs/' '.sandcastle/worktrees/' '.sandcastle/.image-build-hash' '.sandcastle/.image-build-hash-afk')
DOCKERIGNORE_INTERACTIVE=('.env' 'pi-sessions/' 'logs/' 'worktrees/' '.image-build-hash' '.image-build-hash-afk')

# --- shipped-files manifest (one list, three consumers) -------------------------
# Every file this installer installs into the target repo OUTSIDE .sandcastle/
# (--clean removes that directory wholesale, so scaffold contents never appear
# here). The consumers: (1) the provisioning writer — the post-provision
# verify loop below dies if any entry is missing; (2) the --clean uninstaller
# — removes exactly these (bin/lib/herdrrelease.sh used to survive this
# list's hand-copied predecessor, #59); (3) the --clean dirty-install confirm
# — any present entry triggers the prompt. Adding a shipped file means adding
# it HERE; all three consumers follow.
SHIPPED_FILES=(
  "bin/afk.sh"              # launcher, AFK slice (regenerated every run)
  "bin/tui.sh"              # launcher, interactive slice (regenerated every run)
  "bin/lib/envcheck.sh"     # launcher helper (#39): quote-aware key preflight
  "bin/lib/herdrrelease.sh" # launcher helper (#20): herdr pane-release seam
  "bin/lib/imagebuild.sh"   # launcher helper (#60): shared build-if-needed policy
)

# --- flag defaults (docs/specs/install-refactor.md §2, #24): one provisioning,
# --- so --issue-tracker/--template scope to the AFK slice only ------------------
TRACKER="${TRACKER:-github-issues}"   # AFK slice default: stock tracker + gh snippet
TEMPLATE="${TEMPLATE:-blank}"

# Image tags (spec §5/§8): neither build may clobber the other's tag.
IMAGE_NAME="$(printf '%s' "$(basename "$REPO")" | tr '[:upper:]' '[:lower:]' | sed 's/[^a-z0-9_.-]/-/g')"
IMAGE="sandcastle:$IMAGE_NAME"
IMAGE_AFK="sandcastle:${IMAGE_NAME}-afk"

# --- --clean: uninstall — remove everything this script installed into the
#     repo, then exit. Removes .sandcastle/ (Dockerfile, main/tui.mts,
#     .pi/ context + extensions, .env, models.json, sessions, caches, build
#     hash), the bin/afk.sh + bin/tui.sh launchers, and the devDependencies
#     the scripts add
#     (@ai-hero/sandcastle, tsx, zod). Runs BEFORE the docker/jq checks so an
#     uninstall works even without a running daemon.
if [[ "$CLEAN" -eq 1 ]]; then
  cd "$REPO" || die "cannot enter $REPO"
  # Destructive: gate behind an explicit confirmation (skippable with --yes;
  # non-interactive callers must pass --yes so a scripted typo can't wipe
  # .env secrets / session history silently).
  NEEDS_CONFIRM=0
  [[ -d .sandcastle ]] && NEEDS_CONFIRM=1
  for f in ${SHIPPED_FILES[@]+"${SHIPPED_FILES[@]}"}; do
    if [[ -f $f ]]; then NEEDS_CONFIRM=1; fi
  done
  grep -q '@ai-hero/sandcastle' package.json 2>/dev/null && NEEDS_CONFIRM=1
  if [[ "$NEEDS_CONFIRM" -eq 1 && "$YES" -ne 1 ]]; then
    if [[ -t 0 ]]; then
      warn "--clean deletes .sandcastle/ (including .env keys and pi-sessions/ history — NOT recoverable)"
      warn "          and removes the @ai-hero/sandcastle, tsx, zod devDependencies."
      printf 'Type "uninstall" to proceed, anything else to abort: '
      read -r REPLY
      [[ "$REPLY" == "uninstall" ]] || { info "aborted — nothing was removed"; exit 0; }
    else
      die "--clean without a TTY: re-run with --yes to confirm (deletes .sandcastle/ incl. .env + pi-sessions/)."
    fi
  fi
  info "Uninstalling the sandcastle scaffold from ${REPO}…"
  CLEAN_FAILED=0
  if [[ -d .sandcastle ]]; then
    [[ -s .sandcastle/.env ]] && warn ".sandcastle/.env is being deleted — if you pasted a dedicated GreenPT key into it, it is gone (retrieve it from your records)."
    [[ -d .sandcastle/pi-sessions ]] && warn ".sandcastle/pi-sessions/ is being deleted — sandbox session history (-c / -r) is not recoverable."
    rm -rf .sandcastle
    info "removed .sandcastle/"
  else
    info "no .sandcastle/ directory — nothing to remove there"
  fi
  # Shipped-files manifest, consumer 2 of 3 (#59): the removal list is the
  # manifest — every file the installer installs outside .sandcastle/ goes,
  # including the launcher helpers in bin/lib (herdrrelease.sh used to
  # survive this loop's hand-copied predecessor); an emptied bin/lib does
  # not linger.
  for f in ${SHIPPED_FILES[@]+"${SHIPPED_FILES[@]}"}; do
    [[ -f $f ]] || continue
    rm -f "$f"
    case "$f" in
      bin/afk.sh|bin/tui.sh) info "removed $f (launcher — bin/init-repo.sh itself is kept)" ;;
      *)                     info "removed $f (launcher helper shipped by the installer)" ;;
    esac
  done
  rmdir bin/lib 2>/dev/null || true
  if [[ -f package.json ]] && have node && have npm; then
    REMOVED_DEPS=""
    for dep in "@ai-hero/sandcastle" "tsx" "zod"; do
      # bash 3.2-safe dep check via env var (the dep name contains a slash)
      if SA_DEP="$dep" node -e 'const fs=require("fs");const p=JSON.parse(fs.readFileSync("package.json","utf8"));process.exit(p.devDependencies&&p.devDependencies[process.env.SA_DEP]?0:1)'; then
        npm pkg delete "devDependencies.$dep" >/dev/null
        REMOVED_DEPS="$REMOVED_DEPS $dep"
      fi
    done
    if [[ -n "$REMOVED_DEPS" ]]; then
      info "removing devDependencies:$REMOVED_DEPS (npm install syncs package-lock.json and prunes node_modules)…"
      npm install --no-fund --no-audit || { CLEAN_FAILED=1; warn "npm install failed — run it manually to sync package-lock.json and prune node_modules."; }
    fi
  elif [[ -f package.json ]]; then
    warn "node/npm not available — devDependencies (@ai-hero/sandcastle, tsx, zod) were NOT removed from package.json."
  fi
  # Installer-added npm scripts (spec §4 invocation, #41): remove only the
  # two keys the installer added — user-authored scripts survive.
  if [[ -f package.json ]]; then
    REMOVED_SCRIPTS="$(clean_npm_scripts "package.json")" || CLEAN_FAILED=1
    if [[ -n "$REMOVED_SCRIPTS" ]]; then
      info "removed npm scripts:$REMOVED_SCRIPTS"
    fi
  fi
  # Root .dockerignore (#41): the installer MERGED required entries into it
  # (#35), so strip exactly those lines; the file goes away only when
  # nothing user-authored remains.
  DI_STATUS="$(clean_dockerignore ".dockerignore" ${DOCKERIGNORE_ROOT[@]+"${DOCKERIGNORE_ROOT[@]}"})" || CLEAN_FAILED=1
  case "$DI_STATUS" in
    removed)  info "removed .dockerignore (it only held installer-added entries)" ;;
    trimmed)  info "stripped installer-added entries from .dockerignore (your own lines are kept)" ;;
  esac
  for TAG in "$IMAGE" "$IMAGE_AFK"; do
    if have docker && docker image inspect "$TAG" >/dev/null 2>&1; then
      info "sandbox image left in place (outside this repo) — remove with: docker rmi $TAG"
    fi
  done
  info "host-side files (~/.pi, ~/.agents) are never touched."
  if [[ "$CLEAN_FAILED" -eq 1 ]]; then
    warn "uninstall finished WITH WARNINGS — see above (scaffold is gone; fix the remaining issue manually)"
  else
    info "uninstall complete"
  fi
  exit 0
fi

# --- .env gate (docs/specs/install-refactor.md §6) -------------------------------
# .sandcastle/.env is the single key source: write-once, 0600 every run,
# gitignored, values never echoed. Validated BEFORE anything else is written
# or checked; --yes does not bypass it. (On a fresh repo this creates the
# template, then validation fails — nothing else is provisioned until the
# key(s) are pasted in.)
ENV_DIR="$REPO/.sandcastle"
ENV_FILE="$ENV_DIR/.env"
ENV_EXAMPLE="$ENV_DIR/.env.example"
[[ -d "$ENV_DIR" ]] || mkdir -p "$ENV_DIR"

# The parse needs jq (the provider precondition) and node (the JSON walk):
# both die with their tool-missing wording here, before the gate leans on
# them. docker stays checked after the key gate (a bad key never pays for a
# daemon probe).
have jq       || die "jq not found — brew install jq"
have node     || die "node not found"

# What the copied providers declare (issues #90+#91): ONE owner reads it
# (bin/lib/providerkeys.sh) — EVERY provider, no allowlist: the sandbox's
# models.json becomes the host's provider set verbatim. The key gate, the
# canonical env template and both launcher renders draw their names from
# PK_REQUIRED below. GreenPT is no longer required — any non-empty provider
# set is valid; GH_TOKEN stays demanded separately (the one name exempt
# from derivation).
MODELS_SRC="$HOME/.pi/agent/models.json"
[[ -f "$MODELS_SRC" ]] || die "Host pi config not found at $MODELS_SRC"
jq -e '.providers | type == "object" and length > 0' "$MODELS_SRC" >/dev/null 2>&1 \
  || die "No providers in $MODELS_SRC — the sandbox copies your provider set verbatim; add at least one provider, then re-run."
pk_parse "$MODELS_SRC" \
  || die "provider parse failed on $MODELS_SRC (unreadable or not JSON)"
# Violations render as ONE refusal (#91): a block per violating provider,
# each class with its own message. Values are never echoed — the not_ref
# line says <redacted non-ref value>; the fix hints derive the canonical
# name (<PROVIDER>_API_KEY) per provider.
if [[ -n "$PK_VIOLATIONS" ]]; then
  VK_MSG=""
  while IFS=$'\t' read -r VK_PROV VK_KIND VK_DETAIL; do
    [[ -n "$VK_PROV" ]] || continue
    VK_FIX="$(printf '%s' "$VK_PROV" | tr '[:lower:].-' '[:upper:]__')_API_KEY"
    case "$VK_KIND" in
      empty_credential)
        VK_MSG+="
  $VK_PROV: Your models.json $VK_PROV.apiKey is an empty string — pi rejects the entire file ('invalid_state — zero models').
    Refusing to continue: declare a credential or remove the field.
    Fix ~/.pi/agent/models.json to \"apiKey\": \"\${$VK_FIX}\" — the key value goes in .sandcastle/.env." ;;
      command_credential)
        VK_MSG+="
  $VK_PROV: Your models.json $VK_PROV.apiKey is a !command — that would run per request INSIDE the sandbox, where 1Password/Keychain agents and host paths do not exist.
    Refusing to continue: put the key in an env var and reference it.
    Fix ~/.pi/agent/models.json to \"apiKey\": \"\${$VK_FIX}\" — the key value goes in .sandcastle/.env." ;;
      blessed_literal)
        VK_MSG+="
  $VK_PROV: Your models.json $VK_PROV.apiKey is \"$VK_DETAIL\" — pi's documented dummy for local model servers, not a credential this scaffold can serve.
    Refusing to continue: declare a real env-var reference, e.g.:
      jq '.providers.$VK_PROV.apiKey = \"\${$VK_FIX}\"' ~/.pi/agent/models.json
    then put the key value in .sandcastle/.env." ;;
      gh_token_key)
        VK_MSG+="
  $VK_PROV: Your models.json $VK_PROV.apiKey references \${GH_TOKEN} — that is the AFK slice's GitHub token; it must never name a provider key.
    Refusing to continue: declare a provider key of its own.
    Fix ~/.pi/agent/models.json to \"apiKey\": \"\${$VK_FIX}\" — the key value goes in .sandcastle/.env." ;;
      noncanonical_name)
        VK_MSG+="
  $VK_PROV: Your models.json $VK_PROV.apiKey references \${$VK_DETAIL} — the name must be \${$VK_FIX} (derived from the provider name; case, '_', '-' and '.' are ignored).
    Refusing to continue: the derived key names are wired into the .env template, the no-inheritance guards and both launchers.
    The installer never rewrites models.json — fix the reference, then re-run." ;;
      duplicate_name)
        VK_MSG+="
  $VK_PROV: Your models.json providers $VK_PROV and $VK_DETAIL derive the same key name — provider→key must stay injective.
    Refusing to continue: give each provider its own \${<PROVIDER>_API_KEY} reference, then re-run." ;;
      not_ref)
        VK_MSG+="
  $VK_PROV: Your models.json $VK_PROV.apiKey is NOT an env-var reference (got: <redacted non-ref value>).
    Refusing to continue: bake env-var references into images, never literal keys.
    Fix ~/.pi/agent/models.json to \"apiKey\": \"\${$VK_FIX}\" — the key value goes in .sandcastle/.env." ;;
      *)
        VK_MSG+="
  $VK_PROV: provider parse: unknown violation '$VK_KIND' — refusing to continue." ;;
    esac
  done <<< "$PK_VIOLATIONS"
  die "models.json credential violations — refusing to continue (fix ~/.pi/agent/models.json, then re-run):$VK_MSG"
fi
# Soft shapes are reported, not refused (#91): keyless providers contribute
# nothing to the required keys; a missing apiKey field is copied verbatim
# and reported with both readings spelled out.
for PK_P in $PK_KEYLESS; do
  info "provider '$PK_P' is keyless (sentinel \"no key required\") — copied verbatim; no key asked for it."
done
for PK_P in $PK_NO_CREDENTIAL; do
  info "provider '$PK_P' declares NO credential — copied verbatim (no credential declared: either it needs no key, or you forgot to declare one; pi fails at request time if it needs auth)."
done
# Per-provider endpoint summary (installer chatter; the full run report is
# #93). The DECLARED reference name is what the .env template and guards
# use — jq stays installer-only, the names come from the parse above.
while IFS=$'\t' read -r PK_P PK_URL PK_REF; do
  [[ -n "$PK_P" ]] || continue
  case "$PK_REF" in
    "")                 info "provider '$PK_P': $PK_URL (no credential declared)" ;;
    "no key required")  info "provider '$PK_P': $PK_URL (keyless)" ;;
    *)                  info "provider '$PK_P': $PK_URL (key arrives via env var $PK_REF at request time)" ;;
  esac
done < <(jq -r '.providers | to_entries[] | [.key, (.value.baseUrl // ""), (.value.apiKey // "")] | @tsv' "$MODELS_SRC")

# Model reference (spec §4.4, #92): resolved ONCE against the copied set —
# qualified provider/id, exact-remainder validated — then baked into both
# launchers; nothing computes a prefix at run time. pi will not catch a bad
# reference (measured: it warns and sends the request anyway), so this
# validation is the only guard. The default stays a named choice but is
# validated: a repo whose copied set lacks it (or declares it twice) must
# pass --model. Thinking levels come only from --thinking; a level-shaped
# tail in the reference is refused with that remedy spelled out.
pk_model_ref "$MODELS_SRC" "$MODEL" \
  || die "Model reference refused — $PK_MODEL_ERR
  pi will not catch a bad reference (it warns and sends the request anyway), so this validation is the only guard.
  Pass --model <provider/id> (or a bare id unique to one copied provider); thinking levels come from --thinking."
MODEL_REF="$PK_MODEL_REF"
info "model reference: $MODEL_REF (thinking: $THINKING — always the separate flag)."

# Removed-provider guard (#93): a re-run whose default model would silently
# rebind. The previous provisioning baked its qualified reference into
# .sandcastle/tui.mts; if its provider is no longer in the copied set, a
# re-run WITHOUT an explicit --model must stop BEFORE provisioning — pi
# will not catch a bad reference, and a bare default that still resolves
# would quietly re-point the launchers at a different provider. An explicit
# --model is a deliberate re-choice: pk_model_ref validates it (and refuses
# a reference through a removed provider on its own). The previous count is
# never invented: no baked reference (first run, pre-#92 repo, hand-edited
# file) means no guard.
PREV_MODEL_REF="$(pk_prev_model_ref "$REPO/.sandcastle/tui.mts")"
if [[ -n "$PREV_MODEL_REF" && "$PREV_MODEL_REF" == */* && "$MODEL_EXPLICIT" -eq 0 ]]; then
  PREV_PROVIDER="${PREV_MODEL_REF%%/*}"
  if ! jq -e --arg p "$PREV_PROVIDER" '.providers | type == "object" and has($p)' "$MODELS_SRC" >/dev/null 2>&1; then
    die "Model reference '$PREV_MODEL_REF' resolves through provider '$PREV_PROVIDER', which the copied set no longer has — copied providers and ids: $(jq -r '[.providers | to_entries[] | .key + ": " + ([.value.models[]?.id] | join(", "))] | join("; ")' "$MODELS_SRC").
  A re-run must not silently rebind the launchers to a different provider — pass --model <provider/id> to choose explicitly."
  fi
fi

# Stale provider keys (#93): a key the previous models.json required but the
# current copied set no longer does. Reported and LEFT — .env is write-once
# (user-pasted) and is never written to; the canonical .env.example rewrite
# already drops a removed provider's block. The baseline is the models.json
# the previous run left on disk; a hand-copied file is a valid baseline
# (best-effort read: an odd one simply reports nothing).
if pk_stale_env "$ENV_FILE" "$PK_REQUIRED_LIST" "$REPO/.sandcastle/models.json"; then
  for SK in $PK_STALE_KEYS; do
    warn "$SK is still in $ENV_FILE but no copied provider declares it (the previous models.json required it) — left as-is; remove the line if the provider is gone for good."
  done
fi

# Canonical template — committed as .env.example (no secrets), rewritten
# idempotently every run EXCEPT the issue-tracker block below the marker:
# that block is user-owned (the custom-tracker setup doc directs edits
# there) and survives re-runs (#37; bin/lib/envexample.sh). .env is created
# from it ONCE; never overwritten. The required-name lines come from the
# parse owner above (#90/#91) — one comment line + one var line per copied
# provider's declared reference, above the GH_TOKEN anchor.
ENV_TEMPLATE="$(canonical_env_template "$PK_REQUIRED_LIST")"

if [[ -f "$ENV_FILE" ]]; then
  info "$ENV_FILE already exists — leaving it untouched (write-once)."
else
  printf '%s\n' "$ENV_TEMPLATE" > "$ENV_FILE"
  info "wrote $ENV_FILE from the canonical template — paste your key(s) there."
fi
chmod 600 "$ENV_FILE"
# .env.example (no secrets): canonical rewrite per spec §6, except the
# issue-tracker block below the marker — user-owned, preserved across
# re-runs (#37). Canonical header changes still propagate on every run.
ENV_EXAMPLE_STATUS="$(write_env_example "$ENV_EXAMPLE" "$ENV_TEMPLATE")"
case "$ENV_EXAMPLE_STATUS" in
  preserved)  info "kept your issue-tracker block in $ENV_EXAMPLE (user-owned — survives installer re-runs)" ;;
  normalized) info "upgraded $ENV_EXAMPLE to the issue-tracker-block format (canonical template enforced)" ;;
  *)          info "$ENV_EXAMPLE written from the canonical template (issue-tracker block is user-owned and survives re-runs)" ;;
esac
touch "$ENV_DIR/.gitignore"
grep -q '^\.env$' "$ENV_DIR/.gitignore" 2>/dev/null || printf '%s\n' '.env' >> "$ENV_DIR/.gitignore"
grep -q '^pi-sessions/$' "$ENV_DIR/.gitignore" 2>/dev/null || printf '%s\n' 'pi-sessions/' >> "$ENV_DIR/.gitignore"
grep -q '^\.image-build-hash$' "$ENV_DIR/.gitignore" 2>/dev/null || printf '%s\n' '.image-build-hash' >> "$ENV_DIR/.gitignore"
grep -q '^\.image-build-hash-afk$' "$ENV_DIR/.gitignore" 2>/dev/null || printf '%s\n' '.image-build-hash-afk' >> "$ENV_DIR/.gitignore"
# Staged config is re-copied from the host config every run (ADR-0007) — never a
# git object. (Old provisions tracked models.json/advisor.json; the untrack
# migration below/git rm handles them — this keeps them ignored afterward.)
grep -q '^models\.json$' "$ENV_DIR/.gitignore" 2>/dev/null || printf '%s\n' 'models.json' >> "$ENV_DIR/.gitignore"
grep -q '^advisor\.json$' "$ENV_DIR/.gitignore" 2>/dev/null || printf '%s\n' 'advisor.json' >> "$ENV_DIR/.gitignore"

# Validation matrix (spec §6, #24+#91): required = every key the copied
# providers declare (canonical-validated names from the parse owner) +
# GH_TOKEN — every provisioning ships the AFK slice, so GH_TOKEN is always
# demanded (spec: the one name not derived from a provider). Missing, empty,
# or PASTE_* placeholder values all fail — classified AFTER quote stripping
# and trimming (bin/lib/envcheck.sh, #39 M8): a quoted placeholder like
# KEY="PASTE_…" used to slip through and reach the API as a literal key
# once quotes were stripped downstream. ALL provider keys are refused in
# ONE message (#91): one line per key + the file to edit; values are never
# echoed — only key names. --yes never bypasses this gate: provisioning
# stops before any provisioning step until every declared key is real.
env_require_provider_keys "$ENV_FILE" $PK_REQUIRED_LIST
env_require_key "$ENV_FILE" GH_TOKEN
info "key check OK: $ENV_FILE has all required keys (values not shown)."

have docker || die "docker CLI not found — is colima installed? (brew install colima docker && colima start)"
docker info >/dev/null 2>&1 || die "docker daemon unreachable — is colima running? (colima start)"

# Colima only bind-mounts /Users into the VM by default — a repo elsewhere
# (e.g. /tmp) gets an EMPTY bind mount in the container: the TUI sees no files.
case "$REPO" in
  /Users/*) ;;
  *) warn "$REPO is outside /Users — colima does not share it by default."
     warn "The sandbox bind mount will be EMPTY. Move the repo under /Users (or add a colima mount)." ;;
esac
# The container inherits your git identity from the host (sandcastle copies
# user.name/user.email) — without it, commits made in the sandbox fail.
git -C "$REPO" config user.name >/dev/null 2>&1 || git config --global user.name >/dev/null 2>&1 \
  || warn "No git user.name on host — pi cannot commit inside the sandbox until one exists."

[[ "$THINKING" =~ ^(off|minimal|low|medium|high|xhigh|max)$ ]] \
  || die "Invalid --thinking '$THINKING' (expected: off|minimal|low|medium|high|xhigh|max)"

cd "$REPO"

# --- secret-literal gate (spec §8): generated runner files must never carry
# --- key material — they are re-buildable, committed artifacts. Shapes are
# --- word-bounded (#40): prose fragments ("risk-12345678") never match; real
# --- keys (sk-, sk-proj/svcacct, ghp_, github_pat_, xoxb/a/p, AKIA) still do.
secret_literal_gate() {
  local f
  for f in "$@"; do
    if secret_literal_in "$f"; then
      die "SECRET LITERAL detected in $f — generated files must reference env vars, never key values. Remove it before building."
    fi
  done
}

# --- shared: staged models.json (REGENERATED EVERY RUN; renamed from
# --- greenpt-models.json) — spec §5: models.json is a shared file feeding
# --- both images. Called ONCE per run, from the AFK-slice step.
# --- ADR-0007: the file is NOT baked into either image — the launchers
# --- bind-mount it read-only at /home/agent/.sandcastle-config/ and the
# --- image's entrypoint wrapper copies it into /home/agent/.pi/agent/ at
# --- container start.
# Idempotency: always re-derive from the host config so a re-run picks up models
# you added to ~/.pi/agent/models.json since the last run. Same literal-key
# validation as the host-side safety check (defense-in-depth).
generate_models_file() {
local MODELS_FILE P_TR P_LL_NAME P_LL_ADDR RR_LINE
MODELS_FILE=".sandcastle/models.json"
# Copy-all (#91): every provider the host has, verbatim — the parse owner
# (pk_parse, above) already validated the credentials; the ONE permitted
# edit is the loopback translation (pk_translate: host component only,
# scheme/port/path preserved). Translation is pure string classification —
# the installer never dials a provider. jq re-picks {providers} exactly as
# before (other top-level fields were never copied).
pk_translate "$MODELS_SRC" "$MODELS_FILE.new" \
  || { rm -f "$MODELS_FILE.new"; die "provider translation failed on $MODELS_SRC (unreadable or not JSON)"; }
jq '{providers: .providers}' "$MODELS_FILE.new" > "$MODELS_FILE.new.picked" \
  || { rm -f "$MODELS_FILE.new" "$MODELS_FILE.new.picked"; die "models.json extraction failed — $MODELS_SRC lost its providers object?"; }
mv "$MODELS_FILE.new.picked" "$MODELS_FILE.new"
# Translated providers get one note line naming the two things their host
# service must do; link-local addresses cannot be translated — warn and
# continue, never refuse.
for P_TR in $PK_TRANSLATED; do
  info "provider '$P_TR': loopback address translated to host.docker.internal — its host service must (1) bind where the container can reach it and (2) accept host.docker.internal (README, Host prerequisites)."
done
while IFS=$'\t' read -r P_LL_NAME P_LL_ADDR; do
  [[ -n "$P_LL_NAME" ]] || continue
  warn "provider '$P_LL_NAME' uses the link-local address $P_LL_ADDR — it cannot be translated; the sandbox will not reach it unless your network routes it."
done <<< "$PK_LINKLOCAL"
# Defense-in-depth, same owner as the host-side parse above: the copy is
# about to be mounted into the container, so it must classify clean TOO. pk_translate's contract
# (#91) is "everything except loopback baseUrls passes verbatim", so its
# output must pass the exact pk_parse verdict the source passed: every
# credential an env-var reference, the keyless sentinel, or no credential
# at all. The JSON apiKey-value matcher is deliberately NOT applied here:
# its "[^"]-not-$ shape cannot know the sentinel is legitimate — it flagged
# "no key required" and refused every copy-all run with a keyless provider
# (#95); the AFK smoke test's three-way walk is the precedent. Key-SHAPED
# bytes anywhere in the file (sk-, ghp_, AKIA, …) are still caught by
# secret_literal_in below. The command substitution keeps pk_parse's
# buckets away from the caller's — the same protection pk_report relies on
# (#93) — and the || fallback drives the assignment as a condition so
# set -e cannot kill the run mid-gate; an unparseable copy still dies even
# though PK_VIOLATIONS is then empty (fail closed).
GATE_VIOLS="$( { pk_parse "$MODELS_FILE.new" >/dev/null 2>&1 || echo "__pk_parse_failed__"; printf '%s' "$PK_VIOLATIONS"; } )" \
  || GATE_VIOLS="__pk_parse_failed__"
if secret_literal_in "$MODELS_FILE.new" || [[ -n "$GATE_VIOLS" ]]; then
  rm -f "$MODELS_FILE.new"
  die "Generated models.json failed the credential gate — aborted.
$GATE_VIOLS"
fi
# The re-provisioning report (#93): what happened to the provider set.
# The baseline is the models.json the previous run left on disk, read just
# before it is rewritten (a hand-copied file is a valid baseline; a repo
# that never had one reports a first copy-all run, not a previous count).
# Always prints; collapses to one line when nothing changed; a delta or a
# content change carries the consequence: a changed models.json takes
# effect on the next container launch — no image rebuild needed (ADR-0007).
pk_report "$MODELS_FILE" "$MODELS_FILE.new" \
  || { rm -f "$MODELS_FILE.new"; die "re-provisioning report failed on $MODELS_FILE.new"; }
while IFS= read -r RR_LINE; do
  if [[ -n "$RR_LINE" ]]; then info "$RR_LINE"; fi
done <<< "$PK_REPORT_TEXT"
# Two verdicts, two decisions (#96) — one flag must never mean both. The
# WRITE decision is the report's PK_REPORT_WRITE: only `unchanged` discards
# the pending copy (the baseline on disk is already byte-identical); `first`
# MUST write — it has no baseline to preserve, and deleting the generated
# file would leave the staging path empty. There is no BUILD verdict: the
# file is not an image input (ADR-0007), so a change costs nothing at
# build time.
if [[ "$PK_REPORT_WRITE" == "1" ]]; then
  mv "$MODELS_FILE.new" "$MODELS_FILE"
else
  rm -f "$MODELS_FILE.new"
fi
# Untracking migration (ADR-0007): the staged config is generated from host
# config every run, so it must not be a git object — a tracked copy churns
# `M` on every provider edit and invites hand edits that the next provision
# overwrites. If a previous provision tracked it, untrack now (the file
# stays on disk; only the index entry goes) and point at the ADR.
if git ls-files --error-unmatch "$MODELS_FILE" >/dev/null 2>&1; then
  git rm --cached --quiet "$MODELS_FILE"
  info "$MODELS_FILE untracked (ADR-0007: it is regenerated from your host config every provision) — commit the untracking."
fi
# Legacy name migration: greenpt-models.json is gone (renamed to models.json,
# spec §3). Interactive-owned — safe to delete; if git-tracked, commit the
# deletion.
if [[ -f .sandcastle/greenpt-models.json ]]; then
  rm -f .sandcastle/greenpt-models.json
  info "removed legacy .sandcastle/greenpt-models.json (renamed to models.json — commit the deletion)"
fi
}

# --- 1) repo dependencies ----------------------------------------------------
info "Ensuring npm package.json + devDependencies ($REPO)…"
if [[ ! -f package.json ]]; then
  npm init -y >/dev/null
  npm pkg set private=true
  info "created package.json (private)"
fi
if [[ -d node_modules/@ai-hero/sandcastle && -d node_modules/tsx && -d node_modules/zod ]]; then
  SC_VER="$(node -p "require('./node_modules/@ai-hero/sandcastle/package.json').version" 2>/dev/null || echo '?')"
  info "devDependencies already present (@ai-hero/sandcastle ${SC_VER})"
else
  info "installing devDependencies: @ai-hero/sandcastle tsx zod …"
  npm install --save-dev @ai-hero/sandcastle tsx zod
fi

# --- 1b) AFK slice (docs/specs/install-refactor.md §4, ADR-0003) -----------------
# Stock posture: the AFK scaffold is stock `sandcastle init` output plus
# exactly one 7-item parameterization pass on main.mts. In-repo init can never
# run: the §6 gate creates .sandcastle/ (write-once .env) BEFORE provisioning
# and stock scaffold refuses when that directory exists — so the §4 fallback
# applies, made deterministic: the REAL stock init runs in a scratch dir
# (byte-identical output; no bespoke templates anywhere) and the AFK-owned
# files are copied in. Interactive-owned files (Dockerfile, tui.mts,
# bin/tui.sh, .pi/ dirs — §5) are never read or written here. #24: this runs
# on EVERY install — the single provisioning always ships both slices.
provision_afk_slice() {
  info "AFK slice: stock init → Dockerfile.afk → 7-item pass → image $IMAGE_AFK."
  SC_CLI="$REPO/node_modules/@ai-hero/sandcastle/dist/main.js"
  [[ -f "$SC_CLI" ]] || die "@ai-hero/sandcastle not installed — the devDependencies step failed."

  AFK_TMP="$(mktemp -d "${TMPDIR:-/tmp}/afk-init.XXXXXX")"
  # Non-interactive init requires EVERY choice flag — including --create-label,
  # which the spec's command line omits (verified in @ai-hero/sandcastle
  # dist/main.js: resolveConfirmFlag fails without it when no TTY). The label
  # creation itself runs `gh label create` in the scratch dir (a no-git dir —
  # silently ignored by init), so provisioning stays offline-safe.
  if ! ( cd "$AFK_TMP" && node "$SC_CLI" init \
          --agent pi --sandbox docker --template "$TEMPLATE" \
          --issue-tracker "$TRACKER" --model "$MODEL" \
          --create-label true --build-image false --install-template-deps true ); then
    rm -rf "$AFK_TMP"
    die "stock init failed — see output above. (Every choice flag is passed; if this persists it is an installer bug.)"
  fi
  INIT_SC="$AFK_TMP/.sandcastle"
  [[ -f "$INIT_SC/Dockerfile" && -f "$INIT_SC/main.mts" && -f "$INIT_SC/prompt.md" ]] \
    || { rm -rf "$AFK_TMP"; die "stock init output incomplete (missing Dockerfile/main.mts/prompt.md) — refusing."; }
  mkdir -p .sandcastle

  # --- models.json (shared file, spec §5): regenerated from the host config.
  generate_models_file

  # --- Dockerfile.afk (spec §4 AFK image): init output + two documented fixes:
  #   1. the stock template pins the deprecated @mariozechner/pi-coding-agent;
  #      use the current @earendil-works release (the same package the
  #      interactive image installs — models.json semantics must match the
  #      running pi).
  #   2. NO config is baked (ADR-0007): the launchers bind-mount the staged
  #      copies read-only at /home/agent/.sandcastle-config/ and the image's
  #      ENTRYPOINT wrapper copies them into /home/agent/.pi/agent/ at
  #      container start — provider/advisor edits take effect on the next
  #      launch without a rebuild. The dir must be pre-created agent-owned
  #      (a root-owned ~/.pi/agent makes pi fail to load models.json at
  #      startup; the stock recipe renames the user but NOT the group, so
  #      chown agent:agent would fail — use the numeric build args, same as
  #      the interactive Dockerfile).
  # NOTE: `sandcastle docker build-image --dockerfile …` builds with the REPO
  # ROOT as context (dist/chunk-CP3TYXZA.js: `docker build -f resolve(dockerfile) .`),
  # so the COPY source path is .sandcastle/entrypoint.sh.
  AFK_DF=".sandcastle/Dockerfile.afk"
  sed 's|@mariozechner/pi-coding-agent|@earendil-works/pi-coding-agent|' \
    "$INIT_SC/Dockerfile" > "$AFK_TMP/Dockerfile.fixed"
  cat > "$AFK_TMP/entrypoint-block" <<'AFK_ENTRY_EOF'
# Config staging (ADR-0007): the provisioned config is NOT baked — the
# launcher bind-mounts it read-only at /home/agent/.sandcastle-config/ and
# the ENTRYPOINT wrapper copies it into /home/agent/.pi/agent/ at container
# start, so provider/advisor edits take effect on the next launch without a
# rebuild. The dirs must exist and be agent-owned BEFORE startup — a
# root-owned ~/.pi/agent makes pi fail to load models.json. NOTE: the stock
# recipe renames the user but NOT the group (it stays "node"), so chown
# agent:agent would fail — use the numeric build args, same as the
# interactive Dockerfile.
RUN mkdir -p /home/agent/.pi/agent /home/agent/.sandcastle-config
COPY .sandcastle/entrypoint.sh /usr/local/bin/sandcastle-entrypoint.sh
RUN chmod 0755 /usr/local/bin/sandcastle-entrypoint.sh \
 && chown -R "$AGENT_UID:$AGENT_GID" /home/agent/.pi /home/agent/.sandcastle-config
AFK_ENTRY_EOF
  # ENTRYPOINT wrapper + CMD: stock init bakes `ENTRYPOINT ["sleep", "infinity"]`
  # (no CMD); the wrapper must always run — sandcastle starts containers with
  # no command override, so the wrapper execs the CMD (the sleep).
  awk 'NR==FNR { block = block $0 ORS; next }
       /^USER / && !done { printf "%s", block; done=1 }
       { print }' \
    "$AFK_TMP/entrypoint-block" "$AFK_TMP/Dockerfile.fixed" > "$AFK_DF"
  # ENTRYPOINT wrapper + CMD: stock init bakes `ENTRYPOINT ["sleep", "infinity"]`
  # (no CMD); the wrapper must always run — sandcastle starts containers with
  # no command override, so the wrapper execs the CMD (the sleep).
  awk '{ if ($0 == "ENTRYPOINT [\"sleep\", \"infinity\"]") {
           print "# ENTRYPOINT wrapper (ADR-0007): copies the mounted config into pi\x27s dir, then";
           print "# execs the CMD — sandcastle starts containers with no command override, so";
           print "# the wrapper always runs and the CMD is the sleep the sandbox expects.";
           print "ENTRYPOINT [\"/usr/local/bin/sandcastle-entrypoint.sh\"]";
           print "CMD [\"sleep\", \"infinity\"]";
         } else print }' "$AFK_DF" > "$AFK_DF.new" && mv "$AFK_DF.new" "$AFK_DF"
  grep -q '^COPY .sandcastle/entrypoint.sh /usr/local/bin/sandcastle-entrypoint.sh' "$AFK_DF" \
    || { rm -rf "$AFK_TMP"; die "Dockerfile.afk generation failed (config-staging block not inserted)."; }
  grep -q '^ENTRYPOINT \["/usr/local/bin/sandcastle-entrypoint.sh"\]' "$AFK_DF" \
    || { rm -rf "$AFK_TMP"; die "Dockerfile.afk generation failed (entrypoint wrapper not installed)."; }

  # --- main.mts: stock output + the 7-item parameterization pass (the ONLY
  # post-init edit, per ADR-0003). Regenerated every run: installer re-runs
  # reset main.mts to the deterministic stock+pass shape (hand-edits do not
  # survive an installer re-run — keep them in git or re-apply them).
  # The pass program lives in bin/lib/parameterize.awk (extracted verbatim
  # in #34 so tests can drive it offline: test/parameterize.test.mjs).
  cp "$INIT_SC/main.mts" ".sandcastle/main.mts"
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
  # --- when Dockerfile.afk/entrypoint.sh changed, then execs main.mts.
  mkdir -p bin
  # bin/lib/envcheck.sh ships next to the launchers (#39): bin/afk.sh sources
  # it for the quote-aware key preflight. Installer-owned, regenerated every
  # run like bin/afk.sh (hand-edits are lost).
  mkdir -p bin/lib
  cp "$SCRIPT_DIR/lib/envcheck.sh" bin/lib/envcheck.sh
  cp "$SCRIPT_DIR/lib/herdrrelease.sh" bin/lib/herdrrelease.sh
  cp "$SCRIPT_DIR/lib/imagebuild.sh" bin/lib/imagebuild.sh
  # Legacy path migration: the launcher moved from .sandcastle/ to bin/
  # (issue #21). AFK-owned — safe to delete; if git-tracked, commit the
  # deletion.
  if [[ -f .sandcastle/afk.sh ]]; then
    rm -f .sandcastle/afk.sh
    info "removed legacy .sandcastle/afk.sh (launcher moved to bin/afk.sh — commit the deletion)"
  fi
  render_template bin/afk.sh "$SCRIPT_DIR/lib/tpl/afk.sh.tpl" \
    "PROVIDER_KEY_NAMES=$PK_REQUIRED_LIST" \
    || die "template render failed: bin/afk.sh (bin/lib/tpl/afk.sh.tpl missing or corrupt?)"
  chmod +x bin/afk.sh

  # --- secret-literal gate over the AFK-generated files (spec §8)
  secret_literal_gate "$AFK_DF" "$AFK_MAIN" .sandcastle/prompt.md bin/afk.sh

  # --- prompt.md: copy ONLY if absent — it is the user's task description.
  [[ -f .sandcastle/prompt.md ]] || cp "$INIT_SC/prompt.md" .sandcastle/prompt.md
  # SETUP_ISSUE_TRACKER.md: stock github-issues writes none; only a custom
  # tracker produces one. Copy only-if-absent (never clobbers the interactive
  # installer's custom variant, §5).
  if [[ -f "$INIT_SC/SETUP_ISSUE_TRACKER.md" && ! -f .sandcastle/SETUP_ISSUE_TRACKER.md ]]; then
    cp "$INIT_SC/SETUP_ISSUE_TRACKER.md" .sandcastle/SETUP_ISSUE_TRACKER.md
  fi
  # .gitignore: merge init's extra lines (logs/, worktrees/) — the gate owns
  # this file (write-once lines, idempotent).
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
  ensure_dockerignore .dockerignore ${DOCKERIGNORE_ROOT[@]+"${DOCKERIGNORE_ROOT[@]}"}
  if [[ "$ROOT_DI_NEW" -eq 1 ]]; then
    info "created .dockerignore (repo-root build context for Dockerfile.afk) — commit it"
  fi

  # --- AFK image build (sole build point; run() never builds — spec §4)
  HASH_FILE_AFK=".sandcastle/.image-build-hash-afk"
  IMAGE_HASH_AFK="$(image_hash_compute "$AFK_DF" .sandcastle/entrypoint.sh)"
  # Config files are NOT hash inputs (ADR-0007): they are mounted at container
  # start and copied in by the image's entrypoint wrapper — a provider or
  # advisor edit never rebuilds the image.
  AFK_INPUTS_CHANGED=0
  [[ -f "$HASH_FILE_AFK" && "$(cat "$HASH_FILE_AFK" 2>/dev/null)" != "$IMAGE_HASH_AFK" ]] && AFK_INPUTS_CHANGED=1
  if [[ "$SKIP_BUILD" -eq 1 ]]; then
    if docker image inspect "$IMAGE_AFK" >/dev/null 2>&1; then
      info "--skip-build: image $IMAGE_AFK exists — skipping build."
      [[ "$AFK_INPUTS_CHANGED" -eq 1 ]] \
        && warn "Dockerfile.afk/entrypoint.sh changed but --skip-build is set — bin/afk.sh rebuilds before the next AFK run."
    else
      warn "--skip-build is set and the AFK image $IMAGE_AFK does not exist yet — bin/afk.sh builds it on first launch (build-if-needed), or build now with:
  npx @ai-hero/sandcastle docker build-image --dockerfile .sandcastle/Dockerfile.afk --image-name $IMAGE_AFK"
    fi
  elif image_up_to_date "$IMAGE_AFK" "$HASH_FILE_AFK" "$IMAGE_HASH_AFK"; then
    info "AFK image $IMAGE_AFK is up to date — skipping build."
    info "(Force a rebuild: ./bin/afk.sh --rebuild)"
  else
    info "Building AFK image $IMAGE_AFK (dockerfile: .sandcastle/Dockerfile.afk, context: repo root)…"
    image_build "$IMAGE_AFK" .sandcastle/Dockerfile.afk

    # Smoke tests (trimmed for the minimal AFK image: entrypoint, pi, gh,
    # perms). Config is NOT baked (ADR-0007) — the container gets it from the
    # run-time mount via the entrypoint wrapper, so the checks cover the
    # wrapper and the empty config dir only. (No byte-compare: the mount is
    # trusted.)
    info "Smoke test: pi + entrypoint + gh inside $IMAGE_AFK ..."
    docker run --rm --entrypoint sh --user "$(id -u):$(id -g)" -e HOME=/home/agent "$IMAGE_AFK" \
      -c 'test -x /usr/local/bin/sandcastle-entrypoint.sh && test -w /home/agent/.pi/agent && test ! -e /home/agent/.pi/agent/models.json' \
      || die "AFK image check failed (entrypoint wrapper missing or pi config dir ownership/permissions bug) — rebuild:
  docker run --rm --entrypoint sh $IMAGE_AFK -c 'ls -la /usr/local/bin/sandcastle-entrypoint.sh /home/agent/.pi/agent'"
    docker run --rm --entrypoint pi --user "$(id -u):$(id -g)" -e HOME=/home/agent "$IMAGE_AFK" --version \
      || warn "pi --version failed inside the AFK image — inspect manually before the first run."
    docker run --rm --entrypoint gh --user "$(id -u):$(id -g)" -e HOME=/home/agent "$IMAGE_AFK" --version >/dev/null \
      || die "gh missing in the AFK image — github-issues cannot work. (Stock ISSUE_TRACKER_TOOLS recipe should bake it.)"
    image_hash_write "$HASH_FILE_AFK" "$IMAGE_HASH_AFK"
  fi

}
provision_afk_slice

# --- 2) interactive scaffold — installer-AUTHORED, stock init is NEVER run for
# --- this slice (spec §3; the AFK-slice step above is the only init caller) -----
# (docs/specs/install-refactor.md §3: stock init emits AFK-owned files
# (main.mts, prompt.md, SETUP_ISSUE_TRACKER.md); the interactive-slice writer
# produces its own files directly so slice ownership stays structural — one
# installer, both slices, #24.)
DF=".sandcastle/Dockerfile"
mkdir -p .sandcastle

# --- interactive build-context hygiene (issue #35): the interactive image
# --- builds with .sandcastle/ as the context (installer step 6 and
# --- bin/tui.sh build-if-needed alike) and had NO .dockerignore, so every
# --- build shipped .sandcastle/.env (live GreenPT key + GH token),
# --- pi-sessions/ transcripts, logs/, worktrees/ and the image-hash files to
# --- the daemon. Merge the required entries into existence (idempotent;
# --- user-authored entries in an existing .sandcastle/.dockerignore are
# --- preserved).
SC_DI_NEW=0
[[ -f .sandcastle/.dockerignore ]] || SC_DI_NEW=1
ensure_dockerignore .sandcastle/.dockerignore ${DOCKERIGNORE_INTERACTIVE[@]+"${DOCKERIGNORE_INTERACTIVE[@]}"}
if [[ "$SC_DI_NEW" -eq 1 ]]; then
  info "created .sandcastle/.dockerignore (interactive build context: .sandcastle/) — commit it"
fi

# 2a) tracker setup doc — custom variant, written ONLY if absent: once an AFK
#     provisioning exists, its github-issues variant owns this file (spec §5).
SETUP_DOC=".sandcastle/SETUP_ISSUE_TRACKER.md"
if [[ ! -f "$SETUP_DOC" ]]; then
  render_template "$SETUP_DOC" "$SCRIPT_DIR/lib/tpl/SETUP_ISSUE_TRACKER.md.tpl" \
    || die "template render failed: $SETUP_DOC (bin/lib/tpl/SETUP_ISSUE_TRACKER.md.tpl missing or corrupt?)"
  info "wrote .sandcastle/SETUP_ISSUE_TRACKER.md (custom-tracker variant)"
fi
# --- 2b) staged config (models.json + advisor.json) — shared file, already
# --- generated ONCE this run by generate_models_file() in the AFK-slice step
# --- above (identical content feeds both images; it is mounted at container
# --- start, ADR-0007 — never baked).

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
    cp -R "$src" "$EXT_DIR/$item"
  else
    warn "extension '$item' not found in ~/.pi/agent/extensions — skipped"
  fi
done
find "$EXT_DIR" -name .DS_Store -delete 2>/dev/null || true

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
ADV_BAKED=".sandcastle/advisor.json"
if [[ -f "$HOME/.pi/agent/advisor.json" ]]; then
  cp -f "$HOME/.pi/agent/advisor.json" "$ADV_BAKED"
  # Same literal-key check as models.json (both matchers, #62) — advisor.json
  # carries model/effort config only, and must stay secret-free (spec §3).
  if secret_literal_in "$ADV_BAKED" || json_apikey_literal_in "$ADV_BAKED"; then
    rm -f "$ADV_BAKED"
    warn "host advisor.json looks like it contains a secret — NOT staged (the sandbox will not get it)."
  else
    info "advisor.json: copied from host config (no literal-key patterns) — mounted at container start (ADR-0007)."
  fi
else
  rm -f "$ADV_BAKED"
fi
# Untracking migration (ADR-0007), same as models.json in generate_models_file:
# the staged copy is re-copied from the host config every provision.
if git ls-files --error-unmatch "$ADV_BAKED" >/dev/null 2>&1; then
  git rm --cached --quiet "$ADV_BAKED"
  info "$ADV_BAKED untracked (ADR-0007: re-copied from your host config every provision) — commit the untracking."
fi

NPM_LIST=$(printf '"%s" ' ${NPM_EXTENSIONS[@]+"${NPM_EXTENSIONS[@]}"})
# Render the interactive Dockerfile from its template (#61). The hash inputs
# are the RENDERED bytes — byte-fidelity vs the old heredoc output is pinned
# by test/templategolden.test.mjs (a drift would force an image rebuild).
render_template "$DF" "$SCRIPT_DIR/lib/tpl/Dockerfile.tpl" \
  "NPM_EXTENSIONS=$NPM_LIST" \
  || die "template render failed: $DF (bin/lib/tpl/Dockerfile.tpl missing or corrupt?)"

# Render the entrypoint wrapper from its template (ADR-0007) — the image bakes
# it and it copies the mounted config into /home/agent/.pi/agent/ at container
# start. Content has no placeholders, so the render is a pure copy; it is
# still rendered (not shipped) to keep every .sandcastle payload template-
# derived, like the launchers.
render_template .sandcastle/entrypoint.sh "$SCRIPT_DIR/lib/tpl/entrypoint.sh.tpl" \
  || die "template render failed: .sandcastle/entrypoint.sh (bin/lib/tpl/entrypoint.sh.tpl missing or corrupt?)"
chmod 0755 .sandcastle/entrypoint.sh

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
# derived key + GH_TOKEN, baked at render time — three-way equality with the
# models.json references and the launcher gates (asserted by the launchers
# at every start; the installer validated the names at install time).
TUI_GUARD_DELETES=""
for GK in $PK_REQUIRED_LIST GH_TOKEN; do TUI_GUARD_DELETES+="delete process.env.$GK;
"; done
TUI_GUARD_DELETES="${TUI_GUARD_DELETES%$'\n'}"
render_template .sandcastle/tui.mts "$SCRIPT_DIR/lib/tpl/tui.mts.tpl" \
  "MODEL_REF=$MODEL_REF" "THINKING=$THINKING" "IMAGE=$IMAGE" "GUARD_DELETES=$TUI_GUARD_DELETES" \
  || die "template render failed: .sandcastle/tui.mts (bin/lib/tpl/tui.mts.tpl missing or corrupt?)"

info "Writing bin/tui.sh (launcher)…"
mkdir -p bin
# Legacy path migration: the launcher moved from .sandcastle/ to bin/ and was
# renamed (issue #22). Interactive-owned — safe to delete; if git-tracked,
# commit the deletion.
if [[ -f .sandcastle/pi-tui.sh ]]; then
  rm -f .sandcastle/pi-tui.sh
  info "removed legacy .sandcastle/pi-tui.sh (launcher moved to bin/tui.sh — commit the deletion)"
fi
render_template bin/tui.sh "$SCRIPT_DIR/lib/tpl/tui.sh.tpl" \
  "PROVIDER_KEY_NAMES=$PK_REQUIRED_LIST" \
  || die "template render failed: bin/tui.sh (bin/lib/tpl/tui.sh.tpl missing or corrupt?)"
chmod +x bin/tui.sh

# Shipped-files manifest, consumer 1 of 3 (#59): everything the installer
# installs outside .sandcastle/ must exist by now — a provisioning writer
# that forgets a file dies here instead of at the launcher's first run.
for f in ${SHIPPED_FILES[@]+"${SHIPPED_FILES[@]}"}; do
  [[ -f $f ]] || die "provisioning incomplete: $f missing after the run (bug in bin/init-repo.sh — please report)."
done

  # --- secret-literal gate over the interactive-generated files (spec §8)
  secret_literal_gate "$DF" .sandcastle/tui.mts

  # --- 6) build + smoke test ------------------------------------------------------
# IMAGE / IMAGE_AFK are defined right after flag parsing (single source).
HASH_FILE=".sandcastle/.image-build-hash"
# Image inputs are the Dockerfile + the entrypoint script (ADR-0007: config
# is mounted at container start — never an image input, so a provider or
# advisor edit never triggers a rebuild). If none changed since the last
# SUCCESSFUL build, a re-run skips the build entirely — re-running this
# script to change --model/--thinking (tui.mts-only) never needs a rebuild.
HASH_INPUTS=("$DF" .sandcastle/entrypoint.sh)
IMAGE_HASH="$(image_hash_compute "${HASH_INPUTS[@]}")"
if [[ "$SKIP_BUILD" -eq 1 ]]; then
  info "--skip-build: skipping the interactive image build — bin/tui.sh builds it on first launch if missing or stale (build-if-needed), or build now with:"
  info "  npx @ai-hero/sandcastle docker build-image"
elif image_up_to_date "$IMAGE" "$HASH_FILE" "$IMAGE_HASH"; then
  info "Sandbox image ${IMAGE} is up to date — skipping build + smoke tests."
  info "(Force a rebuild: rm $HASH_FILE && npx @ai-hero/sandcastle docker build-image)"
else
  info "Building sandbox image ${IMAGE} (context: .sandcastle/)…"
  image_build "$IMAGE"

  # Smoke test: pi + the entrypoint wrapper inside ${IMAGE}… (the image sets
  # ENTRYPOINT [sandcastle-entrypoint.sh, sleep infinity] — override it for
  # the probes below.)
  info "Smoke test: pi + entrypoint wrapper inside ${IMAGE}…"
  # Config is NOT baked (ADR-0007) — the container gets it from the run-time
  # mount via the entrypoint wrapper, so the image checks cover the wrapper
  # and the empty config dir only. (No byte-compare: the mount is trusted.)
  if docker run --rm --entrypoint sh --user "$(id -u):$(id -g)" -e HOME=/home/agent "$IMAGE" \
      -c 'test -x /usr/local/bin/sandcastle-entrypoint.sh && test -w /home/agent/.pi/agent && test ! -e /home/agent/.pi/agent/models.json'; then
    info "entrypoint wrapper present, pi config dir writable, config not baked."
  else
    die "Entrypoint/permission check failed — inspect the image manually, e.g.:
  docker run --rm --entrypoint sh $IMAGE -c 'ls -la /usr/local/bin/sandcastle-entrypoint.sh /home/agent/.pi/agent'"
  fi
  if docker run --rm --entrypoint pi --user "$(id -u):$(id -g)" -e HOME=/home/agent "$IMAGE" --version; then
    info "pi runs inside the image as your UID."
  else
    warn "pi --version failed inside the image — inspect manually before the first TUI run."
  fi
  # Regression guard: a root-owned /home/agent/.pi/agent makes pi fail to load
  # models.json at startup (auth.json write denied) — provider silently gone.
  if docker run --rm --entrypoint sh --user "$(id -u):$(id -g)" -e HOME=/home/agent "$IMAGE" \
      -c 'test -w /home/agent/.pi/agent && test -w /home/agent/.sandcastle-config'; then
    info "pi config dir is writable by the runtime user."
  else
    die "pi config dir NOT writable in the image (ownership bug) — rebuild with the fixed Dockerfile."
  fi
  # Extensions: npm packages installed into pi's package root, loose files +
  # agent-owned dirs (the runtime hook rm+cps into extensions/, which requires
  # agent ownership of both the dir and its existing content). Also asserts
  # the pi context files (APPEND_SYSTEM.md / AGENTS.md) that exist on the host
  # landed at pi user scope.
  NPM_IMG_LIST=$(printf '%s ' ${NPM_EXTENSIONS[@]+"${NPM_EXTENSIONS[@]}"})
  LOOSE_IMG_LIST=$(printf '%s ' ${LOOSE_EXTENSIONS[@]+"${LOOSE_EXTENSIONS[@]}"})
  PI_MD_IMG_LIST=""
  PI_MD_SIZES=""
  for item in ${PI_CONFIG_FILES[@]+"${PI_CONFIG_FILES[@]}"}; do
    if [[ -f "$HOME/.pi/agent/$item" ]]; then
      PI_MD_IMG_LIST+="$item "
      PI_MD_SIZES+="$item=$(stat_size "$HOME/.pi/agent/$item") "
    fi
  done
  if docker run --rm --entrypoint sh --user "$(id -u):$(id -g)" -e HOME=/home/agent \
      -e NPM_IMG_LIST="$NPM_IMG_LIST" -e LOOSE_IMG_LIST="$LOOSE_IMG_LIST" \
      -e PI_MD_IMG_LIST="$PI_MD_IMG_LIST" -e PI_MD_SIZES="$PI_MD_SIZES" "$IMAGE" \
      -c '
        set -e
        for p in $NPM_IMG_LIST; do
          test -d "/home/agent/.pi/agent/npm/node_modules/$p" || { echo "MISSING npm package: $p" >&2; exit 1; }
        done
        for f in $LOOSE_IMG_LIST; do
          test -e "/home/agent/.pi/agent/extensions/$f" || { echo "MISSING extension file: $f" >&2; exit 1; }
        done
        for f in $PI_MD_IMG_LIST; do
          test -f "/home/agent/.pi/agent/$f" || { echo "MISSING pi context file: $f" >&2; exit 1; }
        done
        for kv in $PI_MD_SIZES; do
          f=${kv%%=*}; want=${kv##*=}
          got=$(wc -c < "/home/agent/.pi/agent/$f" | tr -d " ")
          [ "$got" = "$want" ] || { echo "pi context file $f size mismatch: image=$got host=$want" >&2; exit 1; }
        done
        # Tools baked for pi (fd/rg short-circuit its runtime downloader; uv is
        # the web_fetch Python runner). Must exist, be executable, and RUN.
        for t in fd rg uv uvx; do
          test -x "/home/agent/.pi/agent/bin/$t" || { echo "MISSING tool: $t" >&2; exit 1; }
          "/home/agent/.pi/agent/bin/$t" --version >/dev/null 2>&1 || { echo "tool $t does not run" >&2; exit 1; }
          test -x "/usr/local/bin/$t" || { echo "MISSING PATH symlink: /usr/local/bin/$t" >&2; exit 1; }
        done
        owner=$(stat -c %U /home/agent/.pi/agent/extensions 2>/dev/null)
        [ "$owner" = "agent" ] || { echo "extensions dir owner is $owner, expected agent" >&2; exit 1; }
      '; then
    info "extensions verified in image (${#NPM_EXTENSIONS[@]} npm packages + ${#LOOSE_EXTENSIONS[@]} loose items, agent-owned; fd/rg/uv tools run)."
  else
    die "Extension smoke test failed — inspect with: docker run --rm --entrypoint sh $IMAGE -c 'ls -la /home/agent/.pi/agent/extensions /home/agent/.pi/agent/npm/node_modules'"
  fi
  # pi must actually LOAD the baked config: list packages from settings.json.
  if docker run --rm --entrypoint pi --user "$(id -u):$(id -g)" -e HOME=/home/agent -w /home/agent "$IMAGE" list >/tmp/init-pi-list.$$ 2>&1; then
    info "pi list inside the image:"
    sed 's/^/    /' /tmp/init-pi-list.$$ | head -12
    rm -f /tmp/init-pi-list.$$
  else
    warn "pi list failed inside the image — extensions may not load; check /home/agent/.pi/agent/settings.json."
    rm -f /tmp/init-pi-list.$$
  fi

  info "Egress note: the image reaches the copied providers' endpoints at run time using the env keys in $ENV_FILE (loopback addresses were translated to host.docker.internal — see the README's Host prerequisites)."
  image_hash_write "$HASH_FILE" "$IMAGE_HASH"
fi

# --- done ------------------------------------------------------------------------
cat <<NEXT_EOF

Sandbox ready — ONE provisioning, TWO launchers (the mode choice is run-time only).

  cd $REPO
  bin/tui.sh                  # interactive: pi TUI bound to your working tree
  bin/tui.sh "fix the lint errors"   # with an initial prompt; -c resumes
  bin/afk.sh                  # AFK: build-if-needed + headless ticket-queue run
  npm run afk                 # alias for bin/afk.sh

Interactive slice:
  - The container bind-mounts THIS working tree (head strategy): edits and
    commits you make in the TUI land on your current branch directly.
  - Your host skills (~/.agents/skills) are mounted read-only into the sandbox,
    so /skill:<name> works there too. Host-only dependencies a skill needs
    (MCP servers, pi packages, tools referenced by absolute paths) are NOT
    imported — only the skill files themselves.
  - Extensions live in .sandcastle/.pi/extensions (loose files, tracked in git)
    and are synced into the container at every TUI start — edit them in the
    repo and just relaunch, no rebuild. The ${#NPM_EXTENSIONS[@]} npm
    pi-packages are baked into the image (rebuild = re-run this script).
  - Your pi context files (APPEND_SYSTEM.md / AGENTS.md) are copied from
    ~/.pi/agent into .sandcastle/.pi/agent (tracked in git), baked into the
    image and re-synced at every TUI start — pi loads them at user scope, so
    the sandbox mirrors your local agentic setup. (AFK's prompt.md is AFK-
    owned; this installer never touches it.)
  - Config staging (ADR-0007): models.json (generated from your host
    ~/.pi/agent/models.json, no secrets) and advisor.json are NOT baked into
    the image — the launcher mounts them read-only at container start and
    the image's entrypoint wrapper copies them into /home/agent/.pi/agent/.
    A provider/advisor edit takes effect on the next launch, with no
    rebuild. models.json is read-only inside the sandbox; advisor.json is
    editable there but the change is ephemeral (dies with the container —
    edit ~/.pi/agent/advisor.json on the host and re-provision to keep it).
  - Tools pi expects (fd, ripgrep, uv) are baked into the image as static
    musl binaries in pi's own tool dir (/home/agent/.pi/agent/bin) plus
    /usr/local/bin symlinks — no "fd not found. Downloading..." on session
    start, and web_fetch gets its Python runner (uv) out of the box. Pinned
    versions: fd 10.5.0, ripgrep 15.2.0, uv 0.13.1 — bump in the script and
    re-run to upgrade (any Dockerfile change triggers a rebuild).
  - Sessions persist in .sandcastle/pi-sessions/ (gitignored), so -c / -r work
    across runs even though the container itself is ephemeral.
  - TUI defaults: model=$MODEL_REF, thinking=$THINKING (qualified and
    validated against the copied provider set, #92). Re-run this script with
    different --model/--thinking to change them — no image rebuild needed.
    (Rebuild only after Dockerfile changes: npx @ai-hero/sandcastle docker build-image)
  - The host's node_modules is visible in the container; if native modules
    misbehave (macOS <-> linux), just ask pi to run 'npm install' inside.

AFK slice:
  - Image: $IMAGE_AFK (minimal: node:22-bookworm, pi, gh, git/curl/jq —
    no extensions, context files, fd/rg/uv, or advisor.json).
  - main.mts = stock init output + the 7-item pass: model $MODEL_REF:$THINKING
    (qualified, #92),
    maxIterations 20, branchStrategy merge-to-head, sandbox pinned to
    docker({ imageName: "$IMAGE_AFK", mounts: configMounts }), the host-env
    deletion guard, the config-staging guard, and the errored-turn exit
    guard (#18). Re-running this installer REGENERATES
    main.mts (hand-edits are lost — the installer is the sole writer of the
    stock+pass shape).
  - Task prompt: .sandcastle/prompt.md (edit it, then commit). Issues are read
    from THIS repo's GitHub Issues (the label filter lives in prompt.md; stock
    template uses "Sandcastle"); completed issues are closed with a comment
    (stock github-issues wiring).
  - Rebuilds happen only when Dockerfile.afk or entrypoint.sh changes
    (hash: .sandcastle/.image-build-hash-afk) — enforced at install time here
    and again at run time by bin/afk.sh. Config edits are NOT rebuilds
    (ADR-0007): they take effect on the next launch.

Both slices:
  - Re-running this script is SAFE and picks up new features: tui.mts +
    bin/tui.sh and main.mts + bin/afk.sh are regenerated; each image rebuilds
    only when its own inputs (Dockerfile[.afk] or entrypoint.sh) changed.
    Config files are never inputs (ADR-0007) — a provider/advisor edit costs
    zero rebuilds.
  - Keys come only from .sandcastle/.env (every key the copied providers
    declare, plus GH_TOKEN — 0600, gitignored). Host env values are never
    inherited.
  - The container has no push credential and no SSH keys; YOU push.
  - Treat repo content as untrusted inside the sandbox; check your
    providers' spend controls — a TUI session can burn tokens just like an
    AFK run.
NEXT_EOF
