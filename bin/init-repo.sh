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
#   --model <id>            pi model id                     (default: glm-5.3-flash)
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
# Keys (docs/specs/install-refactor.md §6): .sandcastle/.env is the ONLY source.
# The installer writes it once from the canonical template (0600, gitignored)
# and validates it BEFORE provisioning anything: GREENPT_API_KEY and GH_TOKEN
# are both required — every provisioning ships the AFK slice (github-issues
# tracker + bin/afk.sh). Host env values are NEVER inherited — both
# runner boundaries delete these vars from the process environment.
#
# What it does (one run, both slices):
#   1. npm-install Sandcastle + tsx + zod as repo devDependencies
#   2. Provision the AFK slice via stock `sandcastle init` (scratch dir):
#        - Dockerfile.afk: init's Dockerfile + the pi package rename + a
#          models.json COPY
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
#          and ~/.agents/skills is mounted read-only so all your pi skills
#          work) and bin/tui.sh (launcher). Re-running with new
#          --model/--thinking rewrites both — no image rebuild needed.
#   4. .sandcastle/.env: the gate creates it from the canonical template with
#      EMPTY values (0600, gitignored) and refuses to provision until the keys
#      are real — run 1 writes the template, run 2 provisions.
#   5. Build BOTH images (sandcastle docker build-image) + smoke-test pi inside
#      each — skipped automatically when an image's inputs (its Dockerfile and
#      the baked models.json) did not change since the last successful build
#      (tracked via .image-build-hash / .image-build-hash-afk)
#
#   --clean runs none of the above: it uninstalls instead — removes .sandcastle/
#   (after a confirmation prompt, unless --yes) and the devDependencies this
#   script adds (@ai-hero/sandcastle, tsx, zod), then exits. The built docker
#   image is left in place (a `docker rmi` hint is printed).
#
# Re-running is idempotent: existing .sandcastle files are kept, tui.mts +
# bin/tui.sh and main.mts + bin/afk.sh are regenerated (so new script features
# and --model/--thinking changes apply without a rebuild), Dockerfile blocks
# are upgraded in place.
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
    --model)           need_value "$@"; MODEL="$2"; shift 2 ;;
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
# --- secret-literal gate matcher (issue #40, M10): word-bounded key shapes
# --- (prose like "risk-12345678" no longer fails provisioning; real keys —
# --- including modern sk-proj/sk-svcacct — still trip it, fail-closed) -----
source "$SCRIPT_DIR/lib/secretgate.sh"
# --- --clean uninstall helpers (issue #41, M5): remove the installer-added
# --- npm scripts + root .dockerignore entries without touching user-authored
# --- content ----------------------------------------------------------------
source "$SCRIPT_DIR/lib/clean.sh"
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

# Canonical template — committed as .env.example (no secrets), rewritten
# idempotently every run EXCEPT the issue-tracker block below the marker:
# that block is user-owned (the custom-tracker setup doc directs edits
# there) and survives re-runs (#37; bin/lib/envexample.sh). .env is created
# from it ONCE; never overwritten.
ENV_TEMPLATE=$(cat <<'ENV_TEMPLATE_EOF'
# GreenPT (OpenAI-compatible) — REQUIRED: paste a DEDICATED low-limit key.
GREENPT_API_KEY=
# GitHub token for the in-container gh CLI — required: every provisioning
# ships the AFK slice (github-issues tracker + bin/afk.sh).
GH_TOKEN=
# --- issue-tracker env vars: the block below is USER-OWNED — the installer preserves it across re-runs (#37) ---
# TODO: add any env vars your issue tracker needs (e.g. an API token).
# See .sandcastle/SETUP_ISSUE_TRACKER.md
ENV_TEMPLATE_EOF
)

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

# Validation matrix (spec §6, #24): required = GREENPT_API_KEY + GH_TOKEN,
# always — every provisioning ships the AFK slice. Missing, empty, or PASTE_*
# placeholder values all fail — classified AFTER quote stripping and trimming
# (bin/lib/envcheck.sh, #39 M8): a quoted placeholder like KEY="PASTE_…" used
# to slip through and reach the API as a literal key once quotes were stripped
# downstream. The refusal is the key gate's canonical message (#56) — the
# module owns it; values are never echoed — only key names.
for REQ_KEY in GREENPT_API_KEY GH_TOKEN; do
  env_require_key "$ENV_FILE" "$REQ_KEY"
done
info "key check OK: $ENV_FILE has all required keys (values not shown)."

have docker || die "docker CLI not found — is colima installed? (brew install colima docker && colima start)"
docker info >/dev/null 2>&1 || die "docker daemon unreachable — is colima running? (colima start)"
have jq       || die "jq not found — brew install jq"
have node     || die "node not found"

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
[[ "$MODEL" =~ ^[A-Za-z0-9._:@/-]+$ ]] || die "Suspicious --model id: $MODEL"

MODELS_SRC="$HOME/.pi/agent/models.json"
[[ -f "$MODELS_SRC" ]] || die "Host pi config not found at $MODELS_SRC"
jq -e '.providers.greenpt' "$MODELS_SRC" >/dev/null 2>&1 \
  || die "No 'greenpt' provider in $MODELS_SRC"

# --- SAFETY: the greenpt entry must reference an env var, never a literal key.
#       Container images are re-buildable artifacts; a literal key baked into a
#       Dockerfile is a leaked credential.
APIKEY_REF="$(jq -r '.providers.greenpt.apiKey // ""' "$MODELS_SRC")"
KEY_VAR_NAME="$(env_var_ref_name "$APIKEY_REF")" \
  || die "Your models.json greenpt.apiKey is NOT an env-var reference (got: <redacted non-ref value>).
Refusing to continue: bake env-var references into images, never literal keys.
Fix ~/.pi/agent/models.json to \"apiKey\": \"\${GREENPT_API_KEY}\" — the key value goes in .sandcastle/.env."
# M9 (#39): everything downstream is wired to exactly ONE supported name —
# the .env template, the generated no-inheritance guards, both launchers.
# A differently-named reference would install "successfully" and fail auth at
# first request (with the leak guards deleting the wrong var). Fail at the gate.
[[ "$KEY_VAR_NAME" == "GREENPT_API_KEY" ]] \
  || die "Your models.json greenpt.apiKey references \${$KEY_VAR_NAME} — only \${GREENPT_API_KEY} is supported (the .env template, the generated no-inheritance guards and both launchers are wired to that name).
Fix ~/.pi/agent/models.json to \"apiKey\": \"\${GREENPT_API_KEY}\" — the key value goes in .sandcastle/.env."
BASE_URL="$(jq -r '.providers.greenpt.baseUrl' "$MODELS_SRC")"
info "GreenPT endpoint: $BASE_URL (key arrives via env var $KEY_VAR_NAME at request time)"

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

# --- shared: baked models.json (REGENERATED EVERY RUN; renamed from
# --- greenpt-models.json) — spec §5: models.json is a shared file feeding
# --- both images. Called ONCE per run, from the AFK-slice step.
# Idempotency: always re-derive from the host config so a re-run picks up models
# you added to ~/.pi/agent/models.json since the last run. Same literal-key
# validation as the host-side safety check (defense-in-depth).
generate_models_file() {
MODELS_FILE=".sandcastle/models.json"
MODELS_CHANGED=0
jq '{providers: {greenpt: .providers.greenpt}}' "$MODELS_SRC" > "$MODELS_FILE.new"
if grep -Eq '(sk-[A-Za-z0-9]|api[_-]?key"[[:space:]]*:[[:space:]]*"[^$])' "$MODELS_FILE.new"; then
  rm -f "$MODELS_FILE.new"
  die "Generated models.json looks like it contains a literal key — aborted."
fi
if [[ -f "$MODELS_FILE" ]] && cmp -s "$MODELS_FILE" "$MODELS_FILE.new"; then
  rm -f "$MODELS_FILE.new"
  info "models.json: matches host config (unchanged)"
else
  if [[ -f "$MODELS_FILE" ]]; then
    MODELS_CHANGED=1
    info "models.json: host config changed — image rebuild required"
  else
    info "models.json: generated from host config"
  fi
  mv "$MODELS_FILE.new" "$MODELS_FILE"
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

  # --- models.json (shared file, spec §5): regenerated from the host config.
  generate_models_file

  # --- Dockerfile.afk (spec §4 AFK image): init output + two documented fixes:
  #   1. the stock template pins the deprecated @mariozechner/pi-coding-agent;
  #      use the current @earendil-works release (the same package the
  #      interactive image installs — models.json semantics must match the
  #      running pi).
  #   2. COPY models.json into a pre-created agent-owned dir (a root-owned
  #      ~/.pi/agent makes pi fail to load models.json at startup).
  # NOTE: `sandcastle docker build-image --dockerfile …` builds with the REPO
  # ROOT as context (dist/chunk-CP3TYXZA.js: `docker build -f resolve(dockerfile) .`),
  # so the COPY source path is .sandcastle/models.json.
  AFK_DF=".sandcastle/Dockerfile.afk"
  sed 's|@mariozechner/pi-coding-agent|@earendil-works/pi-coding-agent|' \
    "$INIT_SC/Dockerfile" > "$AFK_TMP/Dockerfile.fixed"
  cat > "$AFK_TMP/models-block" <<'AFK_MODELS_EOF'
# models.json — generated from the host ~/.pi/agent/models.json (no secrets:
# apiKey is an env-var reference resolved at request time). The dir must exist
# and be agent-owned BEFORE the COPY — a root-owned ~/.pi/agent makes pi fail
# to load models.json at startup. NOTE: the stock recipe renames the user but
# NOT the group (it stays "node"), so chown agent:agent would fail — use the
# numeric build args, same as the interactive Dockerfile.
RUN mkdir -p /home/agent/.pi/agent
COPY .sandcastle/models.json /home/agent/.pi/agent/models.json
RUN chown -R "$AGENT_UID:$AGENT_GID" /home/agent/.pi
AFK_MODELS_EOF
  awk 'NR==FNR { block = block $0 ORS; next }
       /^USER / && !done { printf "%s", block; done=1 }
       { print }' \
    "$AFK_TMP/models-block" "$AFK_TMP/Dockerfile.fixed" > "$AFK_DF"
  grep -q '^COPY .sandcastle/models.json /home/agent/.pi/agent/models.json' "$AFK_DF" \
    || { rm -rf "$AFK_TMP"; die "Dockerfile.afk generation failed (models.json COPY block not inserted)."; }

  # --- main.mts: stock output + the 6-item parameterization pass (the ONLY
  # post-init edit, per ADR-0003). Regenerated every run: installer re-runs
  # reset main.mts to the deterministic stock+pass shape (hand-edits do not
  # survive an installer re-run — keep them in git or re-apply them).
  # The pass program lives in bin/lib/parameterize.awk (extracted verbatim
  # in #34 so tests can drive it offline: test/parameterize.test.mjs).
  cp "$INIT_SC/main.mts" ".sandcastle/main.mts"
  AFK_MAIN=".sandcastle/main.mts"
  awk -v model="$MODEL" -v thinking="$THINKING" -v image="$IMAGE_AFK" \
    -f "$SCRIPT_DIR/lib/parameterize.awk" "$AFK_MAIN" > "$AFK_MAIN.new" || { rm -rf "$AFK_TMP" "$AFK_MAIN.new"; die "parameterization pass (spec §4 items 1–5) failed — stock main.mts shape unexpected."; }
  mv "$AFK_MAIN.new" "$AFK_MAIN"

  # --- item 6: errored-turn exit guard (#18; mitigates upstream #17). pi exits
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
  for PAT in "const runResult = await run(" "const AFK_AGENT = pi(" \
             'entry.message.stopReason === "error"' "maxIterations: 20" \
             'branchStrategy: { type: "merge-to-head" }' \
             "imageName: \"$IMAGE_AFK\"" "pi(\"$MODEL:$THINKING\")" \
             "delete process.env.GREENPT_API_KEY" "delete process.env.GH_TOKEN"; do
    grep -q "$PAT" "$AFK_MAIN" || { rm -rf "$AFK_TMP"; die "pass verification failed: missing '$PAT' in main.mts"; }
  done

  # --- AFK launcher bin/afk.sh — written EVERY run (like
  # --- bin/tui.sh: regenerated; hand-edits are lost). Generic tooling: parses
  # --- the image tag from main.mts (single source of truth), rebuilds only
  # --- when Dockerfile.afk/models.json changed, then execs main.mts.
  mkdir -p bin
  # bin/lib/envcheck.sh ships next to the launchers (#39): bin/afk.sh sources
  # it for the quote-aware key preflight. Installer-owned, regenerated every
  # run like bin/afk.sh (hand-edits are lost).
  mkdir -p bin/lib
  cp "$SCRIPT_DIR/lib/envcheck.sh" bin/lib/envcheck.sh
  cp "$SCRIPT_DIR/lib/herdrrelease.sh" bin/lib/herdrrelease.sh
  # Legacy path migration: the launcher moved from .sandcastle/ to bin/
  # (issue #21). AFK-owned — safe to delete; if git-tracked, commit the
  # deletion.
  if [[ -f .sandcastle/afk.sh ]]; then
    rm -f .sandcastle/afk.sh
    info "removed legacy .sandcastle/afk.sh (launcher moved to bin/afk.sh — commit the deletion)"
  fi
  cat > bin/afk.sh <<'AFK_SH_EOF'
#!/usr/bin/env bash
# afk.sh — one command to kick off an AFK (headless) sandcastle run.
#
#   ./bin/afk.sh            build the image if needed, then run the queue
#   ./bin/afk.sh --rebuild  force the image rebuild even if up to date
#   npm run afk             alias for ./bin/afk.sh
#
# Preflights docker + .sandcastle/.env (GREENPT_API_KEY, GH_TOKEN — never
# echoed), builds the AFK image from Dockerfile.afk only when its inputs
# changed (hash: .image-build-hash-afk, the same formula bin/init-repo.sh
# uses, so the two never disagree), smoke-tests a fresh build in ONE container,
# then execs main.mts. run() never builds (spec §4) and main.mts pins the image
# tag, so the tag is parsed FROM main.mts — the launcher cannot build a tag the
# runner won't use. Keys come only from .sandcastle/.env; host env is never
# inherited (main.mts deletes the leak paths itself).
set -euo pipefail

G=$'\033[32m'; Y=$'\033[33m'; R=$'\033[31m'; O=$'\033[0m'
info() { printf '%s\n' "${G}==>${O} $*"; }
warn() { printf '%s\n' "${Y}WARNING:${O} $*" >&2; }
die()  { printf '%s\n' "${R}ERROR:${O} $*" >&2; exit 1; }
usage() { awk 'NR==1{next} /^#/{sub(/^# ?/,"");print;next}{exit}' "$0"; }

cd "$(dirname "${BASH_SOURCE[0]}")/.."          # repo root

REBUILD=0; ARGS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --rebuild) REBUILD=1 ;;
    -h|--help) usage; exit 0 ;;
    *) ARGS+=("$1") ;;                          # forwarded to main.mts verbatim
  esac; shift
done

# --- preflight: docker + keys (values never echoed; same matrix as init-repo.sh)
command -v docker >/dev/null 2>&1 || die "docker CLI not found — is colima installed? (brew install colima docker && colima start)"
docker info >/dev/null 2>&1 || die "docker daemon unreachable — is colima running? (colima start)"

ENVF=.sandcastle/.env
[[ -f $ENVF ]] || die "$ENVF missing — copy .sandcastle/.env.example, paste the keys (0600, gitignored), then re-run."
source bin/lib/envcheck.sh \
  || die "bin/lib/envcheck.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)."
for k in GREENPT_API_KEY GH_TOKEN; do
  env_require_key "$ENVF" "$k"
done
[[ "$(stat -c '%a' "$ENVF" 2>/dev/null || stat -f '%Lp' "$ENVF" 2>/dev/null)" == 600 ]] \
  || warn "$ENVF is not 0600 — chmod 600 $ENVF."
grep -q 'gh issue list' .sandcastle/prompt.md 2>/dev/null \
  || warn ".sandcastle/prompt.md has no 'gh issue list' snippet (blank template?) — the run would start with an empty task."

# --- inputs; image tag parsed from the runner (single source of truth) -----------
MAIN=.sandcastle/main.mts DF=.sandcastle/Dockerfile.afk MODELS=.sandcastle/models.json HASHF=.sandcastle/.image-build-hash-afk
[[ -f $MAIN ]] || die "$MAIN missing — run bin/init-repo.sh to provision."
[[ -f $DF && -f $MODELS ]] || die "AFK image inputs missing ($DF / $MODELS) — run bin/init-repo.sh."
IMG="$(sed -nE 's/.*imageName:[[:space:]]*"([^"]+)".*/\1/p' "$MAIN" | head -n 1)"
[[ -n $IMG ]] || die "no sandbox imageName in $MAIN — re-run bin/init-repo.sh (the launcher builds exactly the tag the runner uses)."
H="$(cat "$DF" "$MODELS" | { command -v shasum >/dev/null 2>&1 && shasum -a 256 || sha256sum; } | awk '{print $1}')"

# --- build ONE-TIME / only when inputs changed (hash written only after a
# --- fully verified build, so a failed build retries next time) ------------------
if [[ $REBUILD -eq 0 ]] && docker image inspect "$IMG" >/dev/null 2>&1 \
   && [[ -f $HASHF ]] && [[ "$(<"$HASHF")" == "$H" ]]; then
  info "AFK image $IMG is up to date — skipping build. (Force: ./bin/afk.sh --rebuild)"
else
  info "Building AFK image $IMG (dockerfile: $DF, context: repo root)…"
  npx --yes @ai-hero/sandcastle docker build-image --dockerfile "$DF" --image-name "$IMG"
  docker image inspect "$IMG" >/dev/null 2>&1 || die "built image $IMG not found — see the build output."

  # Smoke test — ONE container for all four checks (a bad rebuild must fail
  # here, not burn a headless run). pi --version is warn-only, as before.
  REF="$(node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).providers.greenpt.apiKey)' "$MODELS")"
  REF_NAME="$(env_var_ref_name "$REF")" \
    || die "$MODELS greenpt.apiKey is NOT an env-var reference — literal keys must never be baked (use \"\${GREENPT_API_KEY}\"; the value lives in $ENVF)."
  # M9 (#39): re-check the var NAME at launch — a hand-edited models.json
  # pointing at another name would pass the shape check and fail auth at
  # first request (the runner's no-inheritance guards delete only the wired
  # names). Fail here, not mid-run.
  [[ "$REF_NAME" == "GREENPT_API_KEY" ]] \
    || die "$MODELS greenpt.apiKey references \${$REF_NAME} — only \${GREENPT_API_KEY} is supported (the runner's no-inheritance guards are wired to that name). Fix $MODELS (re-run bin/init-repo.sh if unsure)."
  info "Smoke test: pi config + gh + perms inside $IMG ..."
  docker run --rm --entrypoint sh --user "$(id -u):$(id -g)" -e HOME=/home/agent -e REF="$REF" "$IMG" -c '
    node -e "const g=require(\"/home/agent/.pi/agent/models.json\").providers.greenpt;
             if(!g||!g.baseUrl||g.apiKey!==process.env.REF)process.exit(1)" || exit 1
    gh --version >/dev/null 2>&1 || exit 2
    test -w /home/agent/.pi/agent && test -w /home/agent/.pi/agent/models.json || exit 3
    pi --version >/dev/null 2>&1 || echo "WARNING: pi --version failed in the image" >&2
  ' || die "smoke test failed in $IMG (node=1, gh=2, perms=3) — inspect: docker run --rm --entrypoint sh $IMG"
  info "smoke test passed (models.json baked with an env-var ref, gh present, pi config writable)."
  printf '%s\n' "$H" > "$HASHF"
  info "wrote $HASHF (next run skips the build)."
fi

# --- AFK: works the ticket queue headlessly --------------------------------------
info "AFK run starting (image: $IMG): npx tsx .sandcastle/main.mts"
exec npx --yes tsx .sandcastle/main.mts "${ARGS[@]+"${ARGS[@]}"}"
AFK_SH_EOF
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
  if command -v shasum >/dev/null 2>&1; then
    IMAGE_HASH_AFK="$(cat "$AFK_DF" "$MODELS_FILE" | shasum -a 256 | awk '{print $1}')"
  else
    IMAGE_HASH_AFK="$(cat "$AFK_DF" "$MODELS_FILE" | sha256sum | awk '{print $1}')"
  fi
  AFK_INPUTS_CHANGED=0
  [[ -f "$HASH_FILE_AFK" && "$(cat "$HASH_FILE_AFK" 2>/dev/null)" != "$IMAGE_HASH_AFK" ]] && AFK_INPUTS_CHANGED=1
  if [[ "$SKIP_BUILD" -eq 1 ]]; then
    if docker image inspect "$IMAGE_AFK" >/dev/null 2>&1; then
      info "--skip-build: image $IMAGE_AFK exists — skipping build."
      [[ "$AFK_INPUTS_CHANGED" -eq 1 ]] \
        && warn "Dockerfile.afk/models.json changed but --skip-build is set — bin/afk.sh rebuilds before the next AFK run."
    else
      warn "--skip-build is set and the AFK image $IMAGE_AFK does not exist yet — bin/afk.sh builds it on first launch (build-if-needed), or build now with:
  npx @ai-hero/sandcastle docker build-image --dockerfile .sandcastle/Dockerfile.afk --image-name $IMAGE_AFK"
    fi
  elif docker image inspect "$IMAGE_AFK" >/dev/null 2>&1 \
       && [[ -f "$HASH_FILE_AFK" ]] \
       && [[ "$(cat "$HASH_FILE_AFK" 2>/dev/null)" == "$IMAGE_HASH_AFK" ]]; then
    info "AFK image $IMAGE_AFK is up to date — skipping build."
    info "(Force a rebuild: ./bin/afk.sh --rebuild)"
  else
    info "Building AFK image $IMAGE_AFK (dockerfile: .sandcastle/Dockerfile.afk, context: repo root)…"
    npx --yes @ai-hero/sandcastle docker build-image \
      --dockerfile .sandcastle/Dockerfile.afk --image-name "$IMAGE_AFK"
    docker image inspect "$IMAGE_AFK" >/dev/null 2>&1 \
      || die "Built image '$IMAGE_AFK' not found — check the build output above for the actual tag."

    # Smoke tests (trimmed for the minimal AFK image: config, pi, gh, perms).
    info "Smoke test: pi config + gh inside $IMAGE_AFK ..."
    if docker run --rm --entrypoint node -e INIT_EXPECTED_REF="$APIKEY_REF" "$IMAGE_AFK" -e '
      const fs = require("fs");
      const expected = process.env.INIT_EXPECTED_REF;
      const m = JSON.parse(fs.readFileSync("/home/agent/.pi/agent/models.json", "utf8"));
      const g = m.providers && m.providers.greenpt;
      if (!g || !g.baseUrl) throw new Error("greenpt provider missing in container models.json");
      if (g.apiKey !== expected) throw new Error("apiKey is not the expected env-var reference");
      console.log("container pi config OK:", g.baseUrl);
    '; then
      info "container pi config verified (models.json baked, apiKey is an env-var reference)."
    else
      die "AFK container pi-config check failed — inspect with:
  docker run --rm --entrypoint sh $IMAGE_AFK -c 'cat /home/agent/.pi/agent/models.json'"
    fi
    docker run --rm --entrypoint pi --user "$(id -u):$(id -g)" -e HOME=/home/agent "$IMAGE_AFK" --version \
      || warn "pi --version failed inside the AFK image — inspect manually before the first run."
    docker run --rm --entrypoint sh --user "$(id -u):$(id -g)" -e HOME=/home/agent "$IMAGE_AFK" \
      -c 'test -w /home/agent/.pi/agent && test -w /home/agent/.pi/agent/models.json' \
      || die "pi config dir NOT writable in the AFK image (ownership bug) — rebuild."
    docker run --rm --entrypoint gh --user "$(id -u):$(id -g)" -e HOME=/home/agent "$IMAGE_AFK" --version >/dev/null \
      || die "gh missing in the AFK image — github-issues cannot work. (Stock ISSUE_TRACKER_TOOLS recipe should bake it.)"
    printf '%s\n' "$IMAGE_HASH_AFK" > "$HASH_FILE_AFK"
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
  cat > "$SETUP_DOC" <<'SETUP_DOC_EOF'
# Set up your custom issue tracker

You are a coding agent. Finish wiring up the **custom issue tracker** for this Sandcastle project. It was scaffolded in a deliberately broken-until-configured state: until you complete the steps below, every Sandcastle run hard-fails with a pointer back to this file.

## Goal

Wire up the issue tracker so the scaffolded prompts can **list**, **view**, and **close** tasks. There is no runtime abstraction to implement — the tracker commands are baked into the scaffolded files, so you edit those files **in place**.

## 1. Interview the user

Ask the user:

- Which issue tracker do they use (e.g. Jira, Linear, a GitHub repo other than this one, an internal API)?
- How should the sandbox authenticate — a CLI that is already logged in, or an API token? If a token, what is the environment variable name?

## 2. Produce three commands

Work out, together with the user, the shell commands for:

- **list** — print all open tasks **as JSON** (match the shape the built-in trackers emit: an array of objects, each with at least an id/number, title, and body). This is what the agent reads at the start of every iteration.
- **view** `<ID>` — show a single task by id.
- **close** `<ID>` — close a single task by id.

## 3. Edit the scaffolded files in place

- **Dockerfile / Containerfile** — replace the line

  ```
  # TODO: install your issue tracker's CLI here. See .sandcastle/SETUP_ISSUE_TRACKER.md
  ```

  with the install steps for your tracker's CLI (if it needs one).

- **Prompt files (`.sandcastle/*.md`)** — replace the sentinel

  ```
  echo 'No issue tracker configured — run .sandcastle/SETUP_ISSUE_TRACKER.md through your coding agent.' >&2; exit 1
  ```

  with your **list** command. In the prompt file the sentinel sits inside a Sandcastle **shell expression** — a leading `!` followed by the command in backticks — whose output is injected into the prompt before each run. Keep that `!` and the surrounding backticks; replace only the command between them, and **remove the `exit 1`** (leaving it keeps every run hard-failing). Then replace the `<view command — see .sandcastle/SETUP_ISSUE_TRACKER.md>` and `<close command — see .sandcastle/SETUP_ISSUE_TRACKER.md>` markers with your **view** and **close** commands.

- **`.env.example`** — replace the `# TODO` block (below the
  `# --- issue-tracker env vars` marker) with the real env var(s) your
  tracker needs — the installer preserves that block across re-runs — then
  tell the user to set them in `.sandcastle/.env`.

## 4. Build the image

Once the files are wired up, build the sandbox image:

```
sandcastle docker build-image
```

## 5. Verify

Run your **list** command inside the built image and confirm it returns the open tasks as JSON. If it errors, fix the command or the auth and rebuild.
SETUP_DOC_EOF
  info "wrote .sandcastle/SETUP_ISSUE_TRACKER.md (custom-tracker variant)"
fi
# --- 2b) baked models.json — shared file, already generated ONCE this run by
# --- generate_models_file() in the AFK-slice step above (identical content
# --- feeds both images; a second call here would reset MODELS_CHANGED).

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
    # prose instructions, so a pattern hit may be legitimate documentation)
    if grep -Eq 'sk-[A-Za-z0-9]{20}' "$PI_CFG_DIR/$item"; then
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
ADV_BAKED=".sandcastle/advisor.json"
ADVISOR_BLOCK=""
if [[ -f "$HOME/.pi/agent/advisor.json" ]]; then
  cp -f "$HOME/.pi/agent/advisor.json" "$ADV_BAKED"
  # Same literal-key pattern check as models.json — advisor.json carries
  # model/effort config only, and must stay secret-free (spec §3).
  if grep -Eq '(sk-[A-Za-z0-9]|api[_-]?key"[[:space:]]*:[[:space:]]*"[^$])' "$ADV_BAKED"; then
    rm -f "$ADV_BAKED"
    warn "host advisor.json looks like it contains a secret — NOT baked."
  else
    ADVISOR_BLOCK='# >>> pi-tui advisor (added by init-repo.sh) >>>
# Advisor config (pi-advisor-flow) — no literal-key patterns (checked above).
COPY --chown=${AGENT_UID}:${AGENT_GID} advisor.json /home/agent/.pi/agent/advisor.json
# <<< pi-tui advisor <<<'
    info "advisor.json: copied from host config (no literal-key patterns)"
  fi
else
  rm -f "$ADV_BAKED"
fi

NPM_LIST=$(printf '"%s" ' ${NPM_EXTENSIONS[@]+"${NPM_EXTENSIONS[@]}"})
DF_TMP="$(mktemp)"
cat > "$DF_TMP" <<'DF_EOF'
FROM node:22-bookworm

# Install system dependencies
RUN apt-get update && apt-get install -y \
  git \
  curl \
  jq \
  && rm -rf /var/lib/apt/lists/*

# Install GitHub CLI — the exact stock sandcastle recipe (GITHUB_CLI_TOOLS in
# @ai-hero/sandcastle dist/main.js), baked so gh releases ride an image rebuild
# instead of a runtime download (spec §3).
RUN curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg \
  | dd of=/usr/share/keyrings/githubcli-archive-keyring.gpg \
  && echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
  | tee /etc/apt/sources.list.d/github-cli.list > /dev/null \
  && apt-get update && apt-get install -y gh \
  && rm -rf /var/lib/apt/lists/*

# TODO: install your issue tracker's CLI here. See .sandcastle/SETUP_ISSUE_TRACKER.md

# Build-args for UID/GID alignment: sandcastle docker build-image
# defaults these to the host user's UID/GID so image-built files
# and bind-mounted files share an owner without runtime chown.
ARG AGENT_UID=1000
ARG AGENT_GID=1000

# Rename the base image's "node" user to "agent" and align UID/GID.
RUN groupmod -o -g $AGENT_GID node && usermod -o -u $AGENT_UID -g $AGENT_GID -d /home/agent -m -l agent node

# Install pi coding agent (run as root before USER agent)
RUN npm install -g @earendil-works/pi-coding-agent

# pi provider config for GreenPT (OpenAI-compatible). The API key is NOT in the
# image: pi interpolates ${GREENPT_API_KEY} from the container env at request time.
# The dir must pre-exist AND be agent-owned: a root-owned /home/agent/.pi/agent
# blocks pi's auth.json write at startup, which makes models.json fail to load
# entirely. Numeric IDs: the scaffold renames the node user's GID without
# creating an "agent" group, so chown agent:agent would fail.
RUN mkdir -p /home/agent/.pi/agent
COPY models.json /home/agent/.pi/agent/models.json
RUN chown -R "$AGENT_UID:$AGENT_GID" /home/agent/.pi

__ADVISOR_BLOCK__
USER ${AGENT_UID}:${AGENT_GID}
# Extensions baked into the image at pi user scope. The COPY is the baseline
# (also covers non-TUI flows); pi-tui.mts additionally re-syncs the loose
# files from the mounted repo at every container start. The second COPY
# brings the pi context files (APPEND_SYSTEM.md / AGENTS.md) into pi user
# scope — the sandbox mirror of your local ~/.pi/agent setup.
RUN mkdir -p /home/agent/.pi/agent
COPY --chown=${AGENT_UID}:${AGENT_GID} .pi/extensions/ /home/agent/.pi/agent/extensions/
COPY --chown=${AGENT_UID}:${AGENT_GID} .pi/agent/ /home/agent/.pi/agent/
RUN cd /home/agent && for p in __NPM_EXTENSIONS__ ; do pi install "npm:$p" --no-approve || exit 1; done
# Tools pi expects, baked so containers never need runtime downloads:
# fd + ripgrep go into pi's own tool dir (~/.pi/agent/bin — exactly where its
# auto-downloader would put them, so its checks short-circuit), uv enables
# the web_fetch Python runner ("no Python tool runner found" otherwise).
# Static musl builds; arch detected at build time (x86_64/aarch64 — anything
# else fails the build loudly). rg + uv verify against their published
# .sha256 sidecars; fd publishes none (accepted: HTTPS from GitHub releases).
RUN set -e; \
    case "$(uname -m)" in \
      x86_64) ARCH=x86_64 ;; \
      aarch64|arm64) ARCH=aarch64 ;; \
      *) echo "unsupported arch: $(uname -m)" >&2; exit 1 ;; \
    esac; \
    BIN=/home/agent/.pi/agent/bin; mkdir -p "$BIN"; \
    curl -fsSL "https://github.com/sharkdp/fd/releases/download/v10.5.0/fd-v10.5.0-$ARCH-unknown-linux-musl.tar.gz" | tar xz -C /tmp; \
    install -m 0755 "/tmp/fd-v10.5.0-$ARCH-unknown-linux-musl/fd" "$BIN/fd"; \
    curl -fsSL -o "/tmp/ripgrep-15.2.0-$ARCH-unknown-linux-musl.tar.gz" "https://github.com/BurntSushi/ripgrep/releases/download/15.2.0/ripgrep-15.2.0-$ARCH-unknown-linux-musl.tar.gz"; \
    curl -fsSL -o /tmp/rg.sha256 "https://github.com/BurntSushi/ripgrep/releases/download/15.2.0/ripgrep-15.2.0-$ARCH-unknown-linux-musl.tar.gz.sha256"; \
    cd /tmp && sha256sum -c rg.sha256 && cd /home/agent; \
    tar xz -C /tmp -f "/tmp/ripgrep-15.2.0-$ARCH-unknown-linux-musl.tar.gz"; \
    install -m 0755 "/tmp/ripgrep-15.2.0-$ARCH-unknown-linux-musl/rg" "$BIN/rg"; \
    curl -fsSL -o "/tmp/uv-$ARCH-unknown-linux-musl.tar.gz" "https://github.com/astral-sh/uv/releases/download/0.13.1/uv-$ARCH-unknown-linux-musl.tar.gz"; \
    curl -fsSL -o /tmp/uv.sha256 "https://github.com/astral-sh/uv/releases/download/0.13.1/uv-$ARCH-unknown-linux-musl.tar.gz.sha256"; \
    cd /tmp && sha256sum -c uv.sha256 && cd /home/agent; \
    tar xz -C /tmp -f "/tmp/uv-$ARCH-unknown-linux-musl.tar.gz"; \
    install -m 0755 "/tmp/uv-$ARCH-unknown-linux-musl/uv" "$BIN/uv"; \
    ln -sf uv "$BIN/uvx"; \
    rm -rf /tmp/fd-v10.5.0-* /tmp/ripgrep-15.2.0-* /tmp/uv-*-unknown-linux-musl /tmp/rg.sha256 /tmp/uv.sha256
# /usr/local/bin symlinks (root) make the tools visible on every PATH —
# ln -sf keeps this idempotent if the layer ever re-executes.
USER root
RUN ln -sf /home/agent/.pi/agent/bin/fd /usr/local/bin/fd \
 && ln -sf /home/agent/.pi/agent/bin/rg /usr/local/bin/rg \
 && ln -sf /home/agent/.pi/agent/bin/uv /usr/local/bin/uv \
 && ln -sf /home/agent/.pi/agent/bin/uvx /usr/local/bin/uvx
USER ${AGENT_UID}:${AGENT_GID}

WORKDIR /home/agent

# In worktree sandbox mode, Sandcastle bind-mounts the git worktree at /home/agent/workspace
# and overrides the working directory to /home/agent/workspace at container start.
# Structure your Dockerfile so that /home/agent/workspace can serve as the project root.
ENTRYPOINT ["sleep", "infinity"]
DF_EOF
DF_CONTENT="$(cat "$DF_TMP")"
rm -f "$DF_TMP"
DF_CONTENT="${DF_CONTENT/__NPM_EXTENSIONS__/$NPM_LIST}"
DF_CONTENT="${DF_CONTENT/__ADVISOR_BLOCK__/$ADVISOR_BLOCK}"
printf '%s\n' "$DF_CONTENT" > "$DF"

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
# freshness (M11), unit-tested offline by test/herdrworking.test.mjs.
info "Writing .sandcastle/tui.mts (model=$MODEL, thinking=$THINKING)…"
cat > .sandcastle/herdr-working.mjs <<'HERDR_WORKING_EOF'
// herdr-working.mjs — Herdr working/idle detection source (#20 bridge).
// Generated by bin/init-repo.sh; imported by the generated tui.mts.
// Extracted from the bridge (issue #43) so the two defects found there are
// separately testable offline: test/herdrworking.test.mjs.
//
// pi 1.3.0 renders its working spinner outside the text grid (verified live:
// herdr's detection buffer, --source visible, and the published manifest
// rules never see it), so screen scraping cannot detect turns. Use the
// repo-local session JSONL instead: the TUI persists sessions to
// .sandcastle/pi-sessions (in-container path = repo bind mount, host
// visible), pi appends the user message at submission and each message as
// it completes, so a fresh mtime = a live turn. Heuristic limits: a turn
// reads as "working" up to QUIET_MS after its last append, and model
// latency longer than QUIET_MS mid-turn can read as idle.
//
// Issue #43 fixes, both enforced here:
// - M11: freshness is an ABSOLUTE time difference. The old signed check
//   (Date.now() - newest < QUIET_MS) was trivially true for an mtime ahead
//   of the host clock (VM clock drift after suspend/resume, restored file),
//   pinning the pane at "working" until the file changed. Small future skew
//   (clock jitter) still counts as fresh.
// - M12: the session dir resolves relative to THIS module (it ships as a
//   .sandcastle/ sibling of tui.mts), never the process cwd — direct
//   invocation from another directory (a form tui.mts's header suggests)
//   used to throw and report idle forever.
import { readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

export const QUIET_MS = 8000;

// Absolute path of the session dir, independent of the process cwd.
export function sessionsDir(fromUrl = import.meta.url) {
  return resolve(dirname(fileURLToPath(fromUrl)), "pi-sessions");
}

// Newest .jsonl mtime in the dir (0 when there is none).
export function newestSessionMtimeMs(dir) {
  let newest = 0;
  for (const f of readdirSync(dir)) {
    if (!f.endsWith(".jsonl")) continue;
    const m = statSync(join(dir, f)).mtimeMs;
    if (m > newest) newest = m;
  }
  return newest;
}

export function isSessionWorking(dir = sessionsDir(), nowMs = Date.now(), quietMs = QUIET_MS) {
  try {
    const newest = newestSessionMtimeMs(dir);
    return newest > 0 && Math.abs(nowMs - newest) < quietMs;
  } catch {
    return false; // missing/unreadable dir → idle; the bridge must never throw
  }
}
HERDR_WORKING_EOF
cat > .sandcastle/tui.mts <<TUI_EOF
// tui.mts — interactive pi TUI inside the Sandcastle sandbox.
// Generated by init-repo.sh. Re-run init-repo.sh with new --model/--thinking to
// regenerate. Launch via bin/tui.sh (or: npx tsx .sandcastle/tui.mts).
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { interactive, pi, type AgentProvider } from "@ai-hero/sandcastle";
import { docker } from "@ai-hero/sandcastle/sandboxes/docker";
import { isSessionWorking } from "./herdr-working.mjs";

const MODEL = "$MODEL";
const THINKING = "$THINKING";

// Herdr identity (issue #20): herdr's agent prompt gate matches the pane's
// foreground process argv0 against the agent kind. Host pi shows argv0 "pi"
// (process.title), but our host-side foreground process is node/tsx/docker.
// Setting the title makes the TUI's node process match kind "pi" so that
// herdr agent prompt works on the self-reported pane. Applied inside
// startHerdrBridge, behind the herdrActive gate (#44/M13) — outside a Herdr
// pane, ps keeps showing the real node/tsx command line.

// Pin the provider with pi's documented "provider/id" form: bare model ids can
// turn ambiguous the moment a second provider in the container becomes authenticated.
const MODEL_REF = MODEL.includes("/") ? MODEL : "greenpt/" + MODEL;

const base = pi(MODEL_REF);

// pi()'s built-in interactive args omit --thinking, so bake our default in and
// forward optional resume flags. Sandcastle passes any prompt through here.
const agent: AgentProvider = {
  ...base,
  buildInteractiveArgs: ({ prompt }: { prompt: string }) => {
    const args = ["pi", "--model", MODEL_REF, "--thinking", THINKING];
    for (const flag of ["-c", "--continue", "-r", "--resume"]) {
      if (process.argv.slice(2).includes(flag)) args.push(flag);
    }
    if (prompt) args.push(prompt);
    return args;
  },
};

// Skills: pi scans ~/.agents/skills (Agent Skills location), but the sandbox
// only bind-mounts the repo — so mount the HOST skills dir read-only into the
// container's ~/.agents/skills. Every host skill shows up in the TUI, always
// current, no image rebuild needed. Caveat: skills that shell out to host-only
// tools, or rely on host-side pi packages / MCP servers (settings.json), are
// only usable to the extent those dependencies exist inside the container.
const SKILLS_DIR = \`\${homedir()}/.agents/skills\`;
const skillsMounts = existsSync(SKILLS_DIR)
  ? [{ hostPath: SKILLS_DIR, sandboxPath: "/home/agent/.agents/skills", readonly: true }]
  : [];

// Env injected into the container at start (visible to the TUI's docker exec).
const passthroughEnv: Record<string, string> = {
  // Persist TUI sessions inside the repo (gitignored) so -c / -r work across
  // container runs — the container itself is ephemeral.
  PI_CODING_AGENT_SESSION_DIR: "/home/agent/workspace/.sandcastle/pi-sessions",
};
if (process.env.TERM) passthroughEnv.TERM = process.env.TERM;
if (process.env.COLORTERM) passthroughEnv.COLORTERM = process.env.COLORTERM;

// Optional initial prompt: everything after resume flags, joined with spaces.
const initialPrompt = process.argv
  .slice(2)
  .filter((a) => !["-c", "--continue", "-r", "--resume"].includes(a))
  .join(" ");

// Re-sync the pi pieces that can be file-copied from the mounted repo into
// pi's user-scope dir at every container start: (1) loose extensions, (2) the
// context files APPEND_SYSTEM.md / AGENTS.md — pi loads both at user scope,
// so edits apply on the next TUI launch without an image rebuild. Absolute
// paths (sandcastle's hook cwd is the repo mount, but that's an
// implementation detail). npm-packaged extensions live in pi's package root
// and are baked in the image — the rm+cp here only ever touches the
// loose-files dir and never deletes anything else in /home/agent/.pi/agent
// (models.json, settings.json, npm/…).
const piSyncHooks = {
  sandbox: {
    onSandboxReady: [
      {
        command:
          "if [ -d /home/agent/workspace/.sandcastle/.pi/extensions ]; then " +
          "mkdir -p /home/agent/.pi/agent && " +
          "rm -rf /home/agent/.pi/agent/extensions && " +
          "cp -a /home/agent/workspace/.sandcastle/.pi/extensions /home/agent/.pi/agent/extensions; fi; " +
          "for f in /home/agent/workspace/.sandcastle/.pi/agent/*.md; do " +
          '[ -f "\$f" ] && cp -f "\$f" /home/agent/.pi/agent/ 2>/dev/null; done; true',
        timeoutMs: 30_000,
      },
    ],
  },
};

// Security guard (spec §6): host env values must NEVER reach the container.
// Deleting these makes sandcastle's dist-level per-key env fallback
// (file value || process.env[key]) unable to leak host variables —
// keys arrive only from .sandcastle/.env.
delete process.env.GREENPT_API_KEY;
delete process.env.GH_TOKEN;

// --- Herdr bridge (Wiring 1, docs/research/herdr-agent-detection-in-colima.md) ---
// Inside the Colima sandbox the host-side foreground process is the docker
// client, so Herdr cannot see pi by process or screen detection. Herdr's
// self-reporting API (verified live, research §3 D) classifies the pane when
// we tell it. Working/idle detection uses the repo-local session JSONL
// (pi 1.3.0's spinner is invisible to screen scraping — see issue #20).
// Fidelity limit: no blocked state (research §4.1); Wiring 2 (pi extension +
// narrow broker) is the documented upgrade path if approval states matter.
// Gated three ways so this is byte-for-byte inert outside a Herdr pane:
const HERDR_PANE_ID = process.env.HERDR_PANE_ID || "";
const herdrActive =
  process.env.HERDR_ENV === "1" && !!HERDR_PANE_ID && spawnSync("herdr", ["--version"], { encoding: "utf8" }).status === 0;

function startHerdrBridge(): (() => void) | undefined {
  if (!herdrActive) return undefined;
  // Argv0 spoof for herdr's agent prompt gate (see identity comment above) —
  // only inside a Herdr pane (#44/M13).
  process.title = "pi";
  const pane = HERDR_PANE_ID;
  const source = "custom:pi-colima";
  let seq = Date.now(); // --seq must strictly increase per source
  const run = (args: string[]): string => {
    // Never inherit the process stdio: during TUI teardown the fds can already
    // be closed/restored, which makes spawnSync fail silently (EBADF).
    const r = spawnSync("herdr", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return r.status === 0 ? r.stdout || "" : "";
  };
  const report = (state: string) =>
    run(["pane", "report-agent", pane, "--source", source, "--agent", "pi", "--state", state, "--seq", String((seq = Math.max(seq + 1, Date.now())))]);
  // Freshness detection lives in .sandcastle/herdr-working.mjs (issue #43,
  // extracted from this bridge): cwd-independent session-dir resolution (M12)
  // and absolute-difference freshness so future-dated mtimes can't pin
  // "working" (M11). Tested offline by test/herdrworking.test.mjs.
  const working = (): boolean => isSessionWorking();
  let reported = "";
  report("idle");
  reported = "idle";
  const timer = setInterval(() => {
    try {
      const state = working() ? "working" : "idle";
      if (state !== reported) {
        report(state);
        reported = state;
      }
    } catch {
      /* the bridge must never break the TUI */
    }
  }, 2000);
  // Release on exit. Empirically the TUI's ctrl+c teardown does NOT run
  // process.on("exit") handlers nor a finally around interactive() (verified:
  // an instrumented release never fired while the pane showed "Session
  // Complete"), so arm the release on the signals that teardown uses as well.
  // Handlers are additive — sandcastle's own SIGINT cleanup still runs — and
  // release() is idempotent. herdr's idle-shell cleanup stays as the backup.
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    try {
      run(["pane", "release-agent", pane, "--source", source, "--agent", "pi", "--seq", String((seq = Math.max(seq + 1, Date.now())))]);
    } catch {
      /* best-effort */
    }
  };
  process.on("exit", release);
  process.on("SIGINT", release);
  process.on("SIGTERM", release);
  return () => {
    clearInterval(timer);
    release();
  };
}

const stopHerdrBridge = startHerdrBridge();

try {
  await interactive({
  name: "pi-tui",
  agent,
  // head strategy: bind-mount THIS working tree directly — no worktree, no
  // merge step. What you and pi do in the TUI lands on your current branch.
  branchStrategy: { type: "head" },
  // Pin the interactive image tag — bin/tui.sh parses THIS line and builds
  // exactly this tag (single source of truth, same pattern as main.mts for
  // bin/afk.sh). Value: sandcastle's stock defaultImageName for this repo.
  sandbox: docker({ imageName: "$IMAGE", mounts: skillsMounts }),
    hooks: piSyncHooks,
    env: passthroughEnv,
    ...(initialPrompt ? { prompt: initialPrompt } : {}),
  });
} finally {
  stopHerdrBridge?.();
}
TUI_EOF

info "Writing bin/tui.sh (launcher)…"
mkdir -p bin
# Legacy path migration: the launcher moved from .sandcastle/ to bin/ and was
# renamed (issue #22). Interactive-owned — safe to delete; if git-tracked,
# commit the deletion.
if [[ -f .sandcastle/pi-tui.sh ]]; then
  rm -f .sandcastle/pi-tui.sh
  info "removed legacy .sandcastle/pi-tui.sh (launcher moved to bin/tui.sh — commit the deletion)"
fi
cat > bin/tui.sh <<'LAUNCHER_EOF'
#!/usr/bin/env bash
#
# tui.sh — launch the pi agent TUI inside this repo's Sandcastle sandbox.
# Generated by init-repo.sh (re-run init-repo.sh to regenerate tui.mts defaults).
#
# Usage:
#   bin/tui.sh                  # TUI, bound to your working tree
#   bin/tui.sh "initial prompt" # start with an initial prompt
#   bin/tui.sh -c               # continue the most recent session
#   bin/tui.sh -r               # pick a session to resume
#   bin/tui.sh --rebuild        # force the interactive-image rebuild even if up to date
#
# Build-if-needed (issue #26): the interactive image is built only when its tag
# is missing locally or its inputs (.sandcastle/Dockerfile + models.json, plus
# advisor.json when present — the same hash formula and .image-build-hash file
# bin/init-repo.sh uses, so the two never disagree) changed since the last
# successful build. The tag is parsed FROM .sandcastle/tui.mts — the launcher
# cannot build a tag the runner won't use — and the build passes it explicitly
# to the same `sandcastle docker build-image` command the installer uses
# (context: .sandcastle/, where the Dockerfile's COPYs are rooted). The hash
# file is written only after a verified build, so a failed build retries next
# launch.
#
# The key gate (issues #55–#57): the preflight sources bin/lib/envcheck.sh and
# requires GREENPT_API_KEY + GH_TOKEN via env_require_key — the SAME rule the
# installer's gate and bin/afk.sh apply. One rule, three thin adapters: the
# classification, the canonical refusal and its wording live ONLY in the
# module, so the three entry points cannot drift. Posture is fail-closed: a
# missing or placeholder value (quoted/padded placeholders like
# KEY="PASTE_…" included) refuses to launch — BEFORE any image build — naming
# the key, the reason and the fix, never echoing the value. Keys come only
# from .sandcastle/.env (0600, gitignored).
# Run from a real terminal — the TUI needs a TTY.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

# Herdr release seam (issue #42): ships next to the launchers (like #39's
# envcheck.sh); fail fast instead of after a full image build.
source bin/lib/herdrrelease.sh 2>/dev/null \
  || { echo "ERROR: bin/lib/herdrrelease.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)." >&2; exit 1; }

REBUILD=0; ARGS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --rebuild) REBUILD=1 ;;
    *) ARGS+=("$1") ;;                          # forwarded to tui.mts verbatim
  esac; shift
done

have() { command -v "$1" >/dev/null 2>&1; }
have docker || { echo "ERROR: docker CLI not found — is colima installed?" >&2; exit 1; }
docker info >/dev/null 2>&1 || { echo "ERROR: docker daemon unreachable — is colima running? (colima start)" >&2; exit 1; }

# --- key gate (issues #55–#57): source-or-die the module (the AFK launcher's
# --- existing pattern), then require both keys — BEFORE the image build.
ENVF=.sandcastle/.env
source bin/lib/envcheck.sh \
  || { echo "ERROR: bin/lib/envcheck.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)." >&2; exit 1; }
for k in GREENPT_API_KEY GH_TOKEN; do
  env_require_key "$ENVF" "$k"
done

# --- build-if-needed: interactive image (tag parsed from the runner) ------------
TUI=.sandcastle/tui.mts DF=.sandcastle/Dockerfile MODELS=.sandcastle/models.json HASHF=.sandcastle/.image-build-hash
[[ -f $TUI ]] || { echo "ERROR: $TUI missing — run bin/init-repo.sh to provision." >&2; exit 1; }
[[ -f $DF && -f $MODELS ]] || { echo "ERROR: interactive image inputs missing ($DF / $MODELS) — run bin/init-repo.sh to provision." >&2; exit 1; }
IMG="$(sed -nE 's/.*imageName:[[:space:]]*"([^"]+)".*/\1/p' "$TUI" | head -n 1)"
[[ -n $IMG ]] || { echo "ERROR: no sandbox imageName in $TUI — re-run bin/init-repo.sh (the launcher builds exactly the tag the runner uses)." >&2; exit 1; }
# Same hash inputs + formula as bin/init-repo.sh's interactive build.
H_INPUTS=("$DF" "$MODELS")
[[ -f .sandcastle/advisor.json ]] && H_INPUTS+=(.sandcastle/advisor.json)
H="$(cat "${H_INPUTS[@]}" | { command -v shasum >/dev/null 2>&1 && shasum -a 256 || sha256sum; } | awk '{print $1}')"

if [[ $REBUILD -eq 0 ]] && docker image inspect "$IMG" >/dev/null 2>&1 \
   && [[ -f $HASHF ]] && [[ "$(<"$HASHF")" == "$H" ]]; then
  echo "==> Interactive image $IMG is up to date — skipping build. (Force: bin/tui.sh --rebuild)"
else
  echo "==> Building interactive image $IMG (dockerfile: $DF, context: .sandcastle/)…"
  npx --yes @ai-hero/sandcastle docker build-image --image-name "$IMG"
  docker image inspect "$IMG" >/dev/null 2>&1 \
    || { echo "ERROR: built image $IMG not found — see the build output above." >&2; exit 1; }
  printf '%s\n' "$H" > "$HASHF"
  echo "==> wrote $HASHF (next launch skips the build)."
fi

# Herdr release (issues #20 + #42): the TUI's ctrl+c teardown kills the node
# process in a way that skips every JS handler (verified: instrumented
# process.on("exit")/SIGINT handlers never fire), so release at the shell
# level instead. bin/lib/herdrrelease.sh runs the TUI, releases on EVERY exit
# path (clean, non-zero — which the old inline call skipped under set -e —
# and ctrl+c), and keeps the launcher's exit status equal to the TUI's.
if [ -n "${HERDR_PANE_ID:-}" ] && [ "${HERDR_ENV:-}" = 1 ] && command -v herdr >/dev/null 2>&1; then
  run_with_herdr_release "$HERDR_PANE_ID" npx --yes tsx .sandcastle/tui.mts "${ARGS[@]+"${ARGS[@]}"}"
else
  exec npx --yes tsx .sandcastle/tui.mts "${ARGS[@]+"${ARGS[@]}"}"
fi
LAUNCHER_EOF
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
# Image inputs are the Dockerfile + baked models.json (+ advisor.json when
# present). If none changed since the last SUCCESSFUL build, a re-run skips
# the build entirely — re-running this script to change --model/--thinking
# (tui.mts-only) never needs a rebuild.
HASH_INPUTS=("$DF" "$MODELS_FILE")
[[ -f "$ADV_BAKED" ]] && HASH_INPUTS+=("$ADV_BAKED")
if command -v shasum >/dev/null 2>&1; then
  IMAGE_HASH="$(cat "${HASH_INPUTS[@]}" | shasum -a 256 | awk '{print $1}')"
else
  IMAGE_HASH="$(cat "${HASH_INPUTS[@]}" | sha256sum | awk '{print $1}')"
fi
if [[ "$SKIP_BUILD" -eq 1 ]]; then
  info "--skip-build: skipping the interactive image build — bin/tui.sh builds it on first launch if missing or stale (build-if-needed), or build now with:"
  info "  npx @ai-hero/sandcastle docker build-image"
  if [[ "$MODELS_CHANGED" -eq 1 ]]; then
    warn "models.json changed but --skip-build is set — bin/tui.sh rebuilds the image on the next launch."
  fi
elif docker image inspect "$IMAGE" >/dev/null 2>&1 \
     && [[ -f "$HASH_FILE" ]] && [[ "$(cat "$HASH_FILE" 2>/dev/null)" == "$IMAGE_HASH" ]]; then
  info "Sandbox image ${IMAGE} is up to date — skipping build + smoke tests."
  info "(Force a rebuild: rm $HASH_FILE && npx @ai-hero/sandcastle docker build-image)"
else
  info "Building sandbox image ${IMAGE} (context: .sandcastle/)…"
  npx --yes @ai-hero/sandcastle docker build-image

  # The image sets ENTRYPOINT ["sleep", "infinity"] — override it for probes.
  docker image inspect "$IMAGE" >/dev/null 2>&1 \
    || die "Built image '$IMAGE' not found — check the build output above for the actual tag."

  info "Smoke test: pi + greenpt config inside ${IMAGE}…"
  if docker run --rm --entrypoint node -e INIT_EXPECTED_REF="$APIKEY_REF" "$IMAGE" -e '
    const fs = require("fs");
    const expected = process.env.INIT_EXPECTED_REF;
    const m = JSON.parse(fs.readFileSync("/home/agent/.pi/agent/models.json", "utf8"));
    const g = m.providers && m.providers.greenpt;
    if (!g || !g.baseUrl) throw new Error("greenpt provider missing in container models.json");
    if (g.apiKey !== expected) {
      throw new Error("apiKey is not the expected env-var reference");
    }
    console.log("container pi config OK:", g.baseUrl, "| models:", g.models.map(x => x.id).join(", "));
  '; then
    info "container pi config verified (models.json baked, apiKey is an env-var reference)."
  else
    die "Container pi-config check failed — inspect the image manually, e.g.:
  docker run --rm --entrypoint sh $IMAGE -c 'cat /home/agent/.pi/agent/models.json'"
  fi
  if docker run --rm --entrypoint pi --user "$(id -u):$(id -g)" -e HOME=/home/agent "$IMAGE" --version; then
    info "pi runs inside the image as your UID."
  else
    warn "pi --version failed inside the image — inspect manually before the first TUI run."
  fi
  # Regression guard: a root-owned /home/agent/.pi/agent makes pi fail to load
  # models.json at startup (auth.json write denied) — provider silently gone.
  if docker run --rm --entrypoint sh --user "$(id -u):$(id -g)" -e HOME=/home/agent "$IMAGE" \
      -c 'test -w /home/agent/.pi/agent && test -w /home/agent/.pi/agent/models.json'; then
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

  info "Egress note: the image reaches $BASE_URL at run time using the env key."
  printf '%s\n' "$IMAGE_HASH" > "$HASH_FILE"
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
  - Tools pi expects (fd, ripgrep, uv) are baked into the image as static
    musl binaries in pi's own tool dir (/home/agent/.pi/agent/bin) plus
    /usr/local/bin symlinks — no "fd not found. Downloading..." on session
    start, and web_fetch gets its Python runner (uv) out of the box. Pinned
    versions: fd 10.5.0, ripgrep 15.2.0, uv 0.13.1 — bump in the script and
    re-run to upgrade (any Dockerfile change triggers a rebuild).
  - Sessions persist in .sandcastle/pi-sessions/ (gitignored), so -c / -r work
    across runs even though the container itself is ephemeral.
  - TUI defaults: model=$MODEL, thinking=$THINKING. Re-run this script with
    different --model/--thinking to change them — no image rebuild needed.
    (Rebuild only after Dockerfile changes: npx @ai-hero/sandcastle docker build-image)
  - The host's node_modules is visible in the container; if native modules
    misbehave (macOS <-> linux), just ask pi to run 'npm install' inside.

AFK slice:
  - Image: $IMAGE_AFK (minimal: node:22-bookworm, pi, gh, git/curl/jq —
    no extensions, context files, fd/rg/uv, or advisor.json).
  - main.mts = stock init output + the 6-item pass: model $MODEL:$THINKING,
    maxIterations 20, branchStrategy merge-to-head, sandbox pinned to
    docker({ imageName: "$IMAGE_AFK" }), the host-env deletion guard, and the
    errored-turn exit guard (#18). Re-running this installer REGENERATES
    main.mts (hand-edits are lost — the installer is the sole writer of the
    stock+pass shape).
  - Task prompt: .sandcastle/prompt.md (edit it, then commit). Issues are read
    from THIS repo's GitHub Issues (the label filter lives in prompt.md; stock
    template uses "Sandcastle"); completed issues are closed with a comment
    (stock github-issues wiring).
  - Rebuilds happen only when Dockerfile.afk or models.json changes
    (hash: .sandcastle/.image-build-hash-afk) — enforced at install time here
    and again at run time by bin/afk.sh.

Both slices:
  - Re-running this script is SAFE and picks up new features: tui.mts +
    bin/tui.sh and main.mts + bin/afk.sh are regenerated; each image rebuilds
    only when its own inputs (Dockerfile[.afk] or baked models.json) changed.
  - Keys come only from .sandcastle/.env (GREENPT_API_KEY + GH_TOKEN — 0600,
    gitignored). Host env values are never inherited.
  - The container has no push credential and no SSH keys; YOU push.
  - Treat repo content as untrusted inside the sandbox; check GreenPT spend
    controls — a TUI session can burn tokens just like an AFK run.
NEXT_EOF
