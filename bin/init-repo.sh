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
# output + exactly one 6-item parameterization pass on main.mts
# (thinking-as-model-suffix, maxIterations 20, merge-to-head,
# docker({imageName}), host-env deletion guard, errored-turn exit guard #18)
# — no other machinery (ADR-0003). Init runs in a scratch dir and its own
# files are copied in: the §6 .env gate creates .sandcastle/ before
# provisioning and stock scaffold refuses when that directory exists, so
# in-repo init is impossible by design (the §4 fallback, made deterministic).
# The AFK image (sandcastle:<repo>-afk) is built from Dockerfile.afk = init's
# Dockerfile + the pi package rename + a models.json COPY. The runner is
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
#        - Dockerfile.afk: init's Dockerfile + the pi package rename + a models.json COPY
#        - main.mts: init output + the 6-item parameterization pass (§4)
#        - prompt.md (only if absent — it is your task description),
#          SETUP_ISSUE_TRACKER.md (only if init emits one), .gitignore lines,
#          npm scripts (afk / sandcastle), .dockerignore (required
#          context-exclusions MERGED in — user entries preserved, #35)
#        - bin/afk.sh: the launcher (regenerated every run)
#   3. Provision the interactive slice DIRECTLY (stock `init` is NEVER run for
#      it — spec §3, so AFK-owned files are never emitted here):
#        - Dockerfile: gh baked via the exact stock githubcli apt recipe,
#          models.json COPY (generated from YOUR host ~/.pi/agent/models.json,
#          minus secrets, dir pre-created agent-owned — root-owned breaks pi at
#          startup), advisor.json COPY (secret-free), fd/ripgrep/uv baked as
#          static musl binaries so containers never do runtime downloads and
#          web_fetch has its Python runner
#        - .pi/ extensions (loose + baked npm list), .pi/agent context files,
#          SETUP_ISSUE_TRACKER.md (custom variant, only if absent)
#        - .sandcastle/.dockerignore (merged — keeps keys/session data out of
#          the .sandcastle/ build context, #35)
#        - .sandcastle/tui.mts (sandcastle interactive() entry: runs the pi TUI
#          inside the container; head strategy bind-mounts THIS working tree,
#          and ~/.agents/skills + ~/.pi/agent/agents are mounted read-only so
#          all your pi skills and agent definitions work (ADR-0009)) and
#          bin/tui.sh (launcher). Re-running with new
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
#   image is left in place (a `docker rmi` hint is printed). tmp/ + its root-
#   .gitignore line are deliberately left: a human channel, not machinery (#154).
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
info() { printf '%s\n' "${GREEN}==>${OFF} $*"; errtrap_record "$*"; }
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
  # herdr-agent-state.ts is DELIBERATELY ABSENT: it is repo-owned here, not a
  # mirror of the host. The version in .sandcastle/.pi/extensions/ is the
  # transport fork behind the broker (spec §2–§3, #65) — endpoint substitution,
  # hello auth, session-ref strip, channel marker, dead/ok markers. herdr's own
  # updater writes STOCK code to ~/.pi/agent/extensions/, so listing it here
  # meant every install silently replaced the fork with upstream and shipped a
  # client that cannot dial the broker (found 2026-10-20; 200 lines of diff
  # gone, with the diff-inventory header that documents it).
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
# helpers (bin/lib/parameterize.awk) must be found regardless of the invocation cwd (advisor review on #34).
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# --- report-only ERR banner (#160): one handler installer-wide, armed before
# --- any phase work. An unguarded failure under set -euo pipefail now dies
# --- WITH a banner (failing file:line, phase, last info step, re-run hint)
# --- instead of silence. Guarded contexts (if, ||, &&) never fire it — the
# --- explicit || die policies keep their exact wording. Outcomes never
# --- change: same failures, same statuses, more diagnosis.
source "$SCRIPT_DIR/lib/errtrap.sh" || { printf '%s\n' "ERROR: missing $SCRIPT_DIR/lib/errtrap.sh" >&2; exit 1; }
errtrap_install

# --- merged-.dockerignore maintenance (issue #35): BOTH build contexts must
# --- exclude keys and agent data, merged into any existing file (never
# --- skipped — a pre-existing user .dockerignore used to leave
# --- .sandcastle/.env exposed; the interactive context had none at all) ------
source "$SCRIPT_DIR/lib/dockerignore.sh"
# --- host-side size collection for the smoke test (issue #36, M3): GNU-first
# --- with the failed first attempt fully discarded (the old BSD-first line
# --- captured a GNU filesystem dump + size concatenated on Linux) ----------
source "$SCRIPT_DIR/lib/statsize.sh"
# --- the ephemeral shared human location (issue #154): tmp/ at the target
# --- repo's root + its root-.gitignore line; the call site owns messaging ---
source "$SCRIPT_DIR/lib/humantmp.sh"
# --- shared node_modules platform guard (issue #138): the bind-mounted tree is
# --- seen by the host and the sandbox, so esbuild's platform must match this
# --- host — the installer repairs it, the launchers refuse with the fix.
source "$SCRIPT_DIR/lib/nodedeps.sh"
# --- secret-literal gate matcher (issue #40, M10): word-bounded key shapes
# --- (prose like "risk-12345678" no longer fails provisioning; real keys —
# --- including modern sk-proj/sk-svcacct — still trip it, fail-closed) -----
source "$SCRIPT_DIR/lib/secretgate.sh"
# --- the interactive-scaffold phase (slice ② of the installer split, #128):
# --- loose extensions, pi context, gated advisor.json, Dockerfile render,
# --- herdr payloads, tui.mts — one entry function, installer-private.
source "$SCRIPT_DIR/lib/interactiveslice.sh"
# --- the launchers phase (slice ③ of the installer split, #129): both
# --- launcher renders, the launcher gate, the shipped-files verify loop.
source "$SCRIPT_DIR/lib/launchers.sh"
# --- the models-file phase (slice ④ of the installer split, #130): the
# --- shared staged models.json — pk_translate → clean re-parse → pk_report →
# --- write-or-discard (ADR-0007: mounted at container start, never baked).
source "$SCRIPT_DIR/lib/modelsfile.sh"
# --- the key-gate phase (slice ⑤ of the installer split, #131): the §6 gate.
source "$SCRIPT_DIR/lib/keygate.sh"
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
# --- the AFK-slice phase (slice ① of the installer split, #127): Dockerfile.afk
# --- generation (template-rendered), main.mts stock+pass+#18 guard, the AFK
# --- launcher, the secret-gate call, label/npm-scripts/dockerignore hygiene,
# --- image build + smoke battery — one entry function, installer-private.
source "$SCRIPT_DIR/lib/afkslice.sh"
# Required .dockerignore entries per context: dockerignore_entries in
# bin/lib/dockerignore.sh is the single source of truth (#141) — the callers
# pass its output straight to ensure_dockerignore (and clean_dockerignore),
# and the fixed-point test reads the same list, so an entry change without
# regenerating the committed file fails the test naming the line. (The lists
# used to be duplicated here as installer arrays.)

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
  "bin/lib/pimirror.sh"     # launcher helper (ADR-0010, #153): host-version pins
  "bin/lib/nodedeps.sh"     # launcher helper (#138): shared-node_modules platform guard
  "bin/lib/afksync.sh"      # launcher helper (#162): failed-sync recovery guide
)

# --- flag defaults (docs/specs/install-refactor.md §2, #24): one provisioning,
# --- so --issue-tracker/--template scope to the AFK slice only ------------------
TRACKER="${TRACKER:-github-issues}"   # AFK slice default: stock tracker + gh snippet
TEMPLATE="${TEMPLATE:-blank}"

# Image tags (spec §5/§8): neither build may clobber the other's tag.
# Derived from the target repo's basename (#121): lowercased, every character
# outside docker's tag charset transliterated to '-', then leading '-'/'.'
# stripped (a docker tag must START with [a-z0-9_] — basenames like '-repo',
# '.repo', or '+repo' transliterate to an invalid leading character) and
# capped to 120 so the '-afk' suffix keeps the whole tag within docker's
# 128-char limit. A basename with no usable character after sanitization is
# refused, naming the derivation and the fix.
IMAGE_NAME="$(printf '%s' "$(basename "$REPO")" | tr '[:upper:]' '[:lower:]' | sed -e 's/[^a-z0-9_.-]/-/g' -e 's/^[-.]*//' | cut -c1-120)"
if [[ -z "$IMAGE_NAME" ]]; then
  die "cannot derive a docker image tag from the repo directory name '$(basename "$REPO")' — it holds no [a-z0-9_] character after sanitization; rename the directory (add a letter or digit) and re-run"
fi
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
  DI_STATUS="$(clean_dockerignore ".dockerignore" $(dockerignore_entries root))" || CLEAN_FAILED=1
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

# --- the key-gate phase (slice ⑤ of the installer split, #131): the §6 gate —
# --- host parse + verdict die/print, the canonical env template, .env
# --- create-once + chmod, .env.example rewrite, .gitignore lines, the
# --- validation matrix, the model-reference resolution, the removed-provider
# --- guard and the stale-key warn — all in bin/lib/keygate.sh
# --- (installer-private, one entry function). Ordering constraints (the
# --- module header documents them; the sequence here enforces them): the
# --- gate runs before any build, and models.json is validated before the
# --- Dockerfile render. Globals out (the rest of the installer reads them):
# --- ENV_DIR, ENV_FILE, ENV_EXAMPLE, MODELS_SRC, MODEL_REF,
# --- PK_REQUIRED_LIST.
errtrap_phase "key gate (slice ⑤)"
phase_key_gate
# #148: cd BEFORE any cwd-relative writes — the phase blocks below write
# --- repo-relative paths (.sandcastle/…).
cd "$REPO"

# --- the sandbox's git credential (ADR-0012): the repo-scoped fine-grained
# --- PAT (GH_TOKEN, from the key gate above) over HTTPS; the credential
# --- helper + SSH→HTTPS URL rewrites are baked into both images at build
# --- time (Dockerfile[.afk], system gitconfig). Nothing to generate here —
# --- but a pre-ADR-0012 provision may have left a .sandcastle/ssh/ asset set
# --- (a private-key copy) behind. It is INERT (nothing mounts it anymore)
# --- and still gitignored; never delete user-machine state destructively, so
# --- point at it and move on.
if [[ -d .sandcastle/ssh ]]; then
  info "legacy .sandcastle/ssh/ deploy-key assets found (pre-ADR-0012 provision) — no longer used or mounted; safe to delete: rm -rf .sandcastle/ssh"
fi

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

# --- secret-literal gate (spec §8): generated runner files must never carry
# --- key material — they are re-buildable, committed artifacts. The gate lives
# --- in bin/lib/secretgate.sh, beside the shape matchers it composes (#142);
# --- the phase modules that call it source it themselves. The installer's own
# --- call site (the interactive scaffold) is below, and it reaches the gate
# --- through the lib it already sources at the top.

# --- the ephemeral shared human location (issue #154): tmp/ at the repo root,
# --- where the agent drops files the human should see (GLOSSARY; never a git
# --- object; #35 merge posture; --clean leaves dir + line — human channel).
HT_STATUS="$(ensure_human_tmp)" || die "could not provision tmp/ — see the error above"
case "$HT_STATUS" in
  created)  info "created tmp/ (the ephemeral shared human location — the agent places files here for you) and .gitignore ignoring it — commit .gitignore" ;;
  appended) info "added tmp/ to .gitignore (the ephemeral shared human location) — your existing lines are kept" ;;
esac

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
# Shared node_modules (issue #138): the tree can be present yet hold the OTHER
# platform's native binaries — an npm install run inside the sandbox writes
# linux-arm64 into a directory the host reads. The presence check above cannot
# see that, so esbuild's platform is verified (and repaired) here, where the
# dependency tree is already being managed.
nd_repair node_modules "$(node -p 'process.platform + "-" + process.arch' 2>/dev/null || echo unknown)"

# --- 1b) AFK slice (docs/specs/install-refactor.md §4, ADR-0003) -----------------
# Stock posture: the AFK scaffold is stock `sandcastle init` output plus
# exactly one 6-item parameterization pass on main.mts. In-repo init can never
# run: the §6 gate creates .sandcastle/ (write-once .env) BEFORE provisioning
# and stock scaffold refuses when that directory exists — so the §4 fallback
# applies, made deterministic: the REAL stock init runs in a scratch dir
# (byte-identical output; no bespoke templates anywhere) and the AFK-owned
# files are copied in. Interactive-owned files (Dockerfile, tui.mts,
# bin/tui.sh, .pi/ dirs — §5) are never read or written here. #24: this runs
# on EVERY install — the single provisioning always ships both slices.
provision_afk_slice() {
  info "AFK slice: stock init → Dockerfile.afk → 6-item pass → image $IMAGE_AFK."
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

  # --- models.json (shared file, spec §5): regenerated from the host config —
  # --- the models-file phase (slice ④ of the installer split, #130):
  # --- pk_translate → the clean-classification re-parse of the copy →
  # --- pk_report → write-or-discard, all in bin/lib/modelsfile.sh
  # --- (installer-private, one entry function). Globals out are pinned
  # --- (#96/#109): MODELS_FILE survives the phase. ADR-0007: there is no
  # --- build verdict — the staged copy is mounted, never baked.
  errtrap_phase "models file (slice ④)"
  phase_models_file

  # --- the AFK phase (slice ① of the installer split, #127): Dockerfile.afk
  # --- (template-rendered), main.mts (stock + pass + #18 guard), the AFK
  # --- launcher, the secret gate, the label + npm scripts + dockerignore
  # --- hygiene, then the image build + smoke battery — all in
  # --- bin/lib/afkslice.sh (installer-private, one entry function, pk_parse-
  # --- style args/buckets). Stock output + models.json are already in place.
  errtrap_phase "AFK slice (slice ①)"
  phase_afk_slice "$INIT_SC" "$AFK_TMP"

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
ensure_dockerignore .sandcastle/.dockerignore $(dockerignore_entries interactive)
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
# --- 2b) staged models.json — shared file, already generated ONCE this run by
# --- phase_models_file() in the AFK-slice step above (identical content feeds
# --- both images; a second call would re-run the report on its own output).
# --- ADR-0007: it is MOUNTED at container start, never baked — no build
# --- verdict and no --skip-build consequence (a provider edit never rebuilds).

# --- the interactive scaffold phase (slice ② of the installer split, #128):
# --- loose extensions + pi context + advisor.json (gated) + the Dockerfile
# --- render + herdr payloads + tui.mts — all in bin/lib/interactiveslice.sh
# --- (installer-private, one entry function, zero args: pure generation from
# --- the host config globals; models.json was already generated once above).
# --- The launcher render, shipped-files manifest, secret-literal gate call
# --- site, build + smoke battery and done banner stay installer-side.
errtrap_phase "interactive scaffold (slice ②)"
phase_interactive_scaffold

# --- the launchers phase (slice ③ of the installer split, #129): both
# --- launcher renders (tui.sh + afk.sh — the latter moved out of the AFK
# --- phase module), the launcher secret-literal gate, and the shipped-files
# --- verify loop — all in bin/lib/launchers.sh (installer-private, one entry
# --- function). Ordering constraint: runs after both slices' artifacts exist
# --- — the sequence here (AFK phase → interactive-scaffold phase → this
# --- phase) enforces it.
errtrap_phase "launchers (slice ③)"
phase_launchers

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
errtrap_phase "image build + smoke"
HASH_INPUTS=("$DF" .sandcastle/entrypoint.sh)
# #160: guarded explicitly — the known-fragile substitution: if the hash
# compute dies, set -e alone would exit near-silent; die names the remedy.
IMAGE_HASH="$(image_hash_compute "${HASH_INPUTS[@]}")" \
  || die "image hash compute failed on ${HASH_INPUTS[*]} — cannot decide rebuild freshness; re-run bin/init-repo.sh"
# pi-state gate (#153): pi and the npm pi-packages float at BUILD time and
# docker's layer cache keys on the command string — never the registry — so a
# drift-triggered rebuild must DEFEAT the cache or it replays the frozen
# `pi install` layer. The manifest (host pi version + the baked packages'
# host-installed versions) is recorded after a verified build; a host
# `pi update` / `pi update --extensions` forces the rebuild at the next
# launcher launch (and this install-time gate keeps a re-run consistent).
PISTATE=.sandcastle/.pi-state
PI_MANIFEST="$(pi_state_manifest "$DF")"
PI_DRIFTED=0
pi_state_fresh "$PISTATE" "$PI_MANIFEST" || PI_DRIFTED=1
if [[ "$SKIP_BUILD" -eq 1 ]]; then
  info "--skip-build: skipping the interactive image build — bin/tui.sh builds it on first launch if missing or stale (build-if-needed), or build now with:"
  info "  npx @ai-hero/sandcastle docker build-image"
elif image_up_to_date "$IMAGE" "$HASH_FILE" "$IMAGE_HASH" && pi_state_fresh "$PISTATE" "$PI_MANIFEST"; then
  info "Sandbox image ${IMAGE} is up to date — skipping build + smoke tests."
  info "(Force a rebuild: rm $HASH_FILE && npx @ai-hero/sandcastle docker build-image)"
else
  FORCE=0
  if [[ "$PI_DRIFTED" -eq 1 ]]; then
    FORCE=1
    info "Host pi state changed since the last build — forcing a cache-defeating rebuild (#153):"
    pi_state_diff "$PISTATE" "$PI_MANIFEST"
  fi
  info "Building sandbox image ${IMAGE} (context: .sandcastle/)…"
  image_build_maybe_forced "$IMAGE" "$FORCE"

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
  # pi must actually LOAD the mounted config: list packages from settings.json.
  pi_list_out="$(mktemp "${TMPDIR:-/tmp}/init-pi-list.XXXXXX")" || die "mktemp failed — cannot probe the image."
  if docker run --rm --entrypoint pi --user "$(id -u):$(id -g)" -e HOME=/home/agent -w /home/agent "$IMAGE" list >"$pi_list_out" 2>&1; then
    info "pi list inside the image:"
    sed 's/^/    /' "$pi_list_out" | head -12
    rm -f "$pi_list_out"
  else
    warn "pi list failed inside the image — extensions may not load; check /home/agent/.pi/agent/settings.json."
    rm -f "$pi_list_out"
  fi

  info "Egress note: the image reaches the copied providers' endpoints at run time using the env keys in $ENV_FILE (loopback addresses were translated to host.docker.internal — see the README's Host prerequisites)."
  image_hash_write "$HASH_FILE" "$IMAGE_HASH"
  pi_state_write "$PISTATE" "$PI_MANIFEST"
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
  - Your host agent registry (~/.pi/agent/agents) is mounted read-only too
    (ADR-0009), so the baked subagent extension dispatches your own agent
    definitions; a host without a registry launches with a warning and the
    skills that name agents (research, bug-hunter, code-review) degrade to
    the driving session.
  - Extensions live in .sandcastle/.pi/extensions (loose files, tracked in git)
    and are synced into the container at every TUI start — edit them in the
    repo and just relaunch, no rebuild. The ${#NPM_EXTENSIONS[@]} npm
    pi-packages are baked into the image; a host `pi update --extensions`
    (or `pi update`) is detected at the next bin/tui.sh / bin/afk.sh start,
    which forces a cache-defeating rebuild (#153) — no hand-run command.
  - Your pi context files (APPEND_SYSTEM.md / AGENTS.md) are copied from
    ~/.pi/agent into .sandcastle/.pi/agent (tracked in git), baked into the
    image and re-synced at every TUI start — pi loads them at user scope, so
    the sandbox mirrors your local agentic setup. (AFK's prompt.md is AFK-
    owned; this installer never touches it.)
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
  - main.mts = stock init output + the 6-item pass: model $MODEL_REF:$THINKING
    (qualified, #92),
    maxIterations 20, branchStrategy merge-to-head, sandbox pinned to
    docker({ imageName: "$IMAGE_AFK" }), the host-env deletion guard, and the
    errored-turn exit guard (#18). Re-running this installer REGENERATES
    main.mts (hand-edits are lost — the installer is the sole writer of the
    stock+pass shape).
  - Task prompt: .sandcastle/prompt.md (edit it, then commit). Issues are read
    from THIS repo's GitHub Issues (the label filter lives in prompt.md; stock
    template uses "Sandcastle"); completed issues are closed with a comment
    (stock github-issues wiring).
  - Rebuilds happen only when Dockerfile.afk or entrypoint.sh changes — or
    the host's pi version drifts (ADR-0010: bin/afk.sh re-pins the CLI line
    before hashing). models.json/advisor.json are NOT build inputs
    (ADR-0007): they are mounted at container start.

Both slices:
  - Re-running this script is SAFE and picks up new features: tui.mts +
    bin/tui.sh and main.mts + bin/afk.sh are regenerated; each image rebuilds
    only when its own inputs (Dockerfile[.afk] or entrypoint.sh) changed, or
    the host's pi versions drifted (ADR-0010 re-pin at launch; ADR-0007:
    config is mounted, not baked — provider/advisor edits never rebuild).
  - Keys come only from .sandcastle/.env (every key the copied providers
    declare, plus GH_TOKEN — 0600, gitignored). Host env values are never
    inherited.
  - The container's ONE git credential is the repo-scoped fine-grained PAT
    (GH_TOKEN from .sandcastle/.env) over HTTPS (ADR-0012): the credential
    helper + SSH→HTTPS URL rewrites are baked into the images. Nothing
    account-wide rides along — keep the PAT scoped to this repo only.
  - You still review and push deliberately — the review step is procedural
    now (the sandbox CAN push), so run git log/diff before you push.
  - Treat repo content as untrusted inside the sandbox; check your
    providers' spend controls — a TUI session can burn tokens just like an
    AFK run.
NEXT_EOF
