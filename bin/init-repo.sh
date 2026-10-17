#!/usr/bin/env bash
#
# init-repo.sh — wire up pi + GreenPT + Sandcastle in ONE git repo, in ONE of
# two modes (docs/specs/install-refactor.md):
#
#   interactive (default)  pi agent TUI inside the container, attached to your
#                          real working tree (full QoL image: gh, extensions,
#                          context files, fd/rg/uv)
#   --afk                  unattended Sandcastle runner (stock main.mts loop,
#                          minimal image, stock github-issues tracker)
#
# Usage:
#   init-repo.sh /path/to/repo [options]
#
# Options:
#   --model <id>            pi model id                     (default: glm-5.3-flash)
#   --thinking <level>      thinking level                  (default: medium;
#                           off|minimal|low|medium|high|xhigh|max)
#   --issue-tracker <name>  custom|github-issues|beads      (default: custom;
#                           AFK default: github-issues)
#   --template <name>       AFK ONLY — sandcastle template passed to
#                           `sandcastle init` (default: blank)
#   --afk                   AFK install: unattended runner instead of the TUI
#   --clean                 uninstall: remove .sandcastle/ and the devDependencies
#                           this script added (@ai-hero/sandcastle, tsx, zod),
#                           then exit. Asks for confirmation (skipped with --yes;
#                           non-TTY without --yes aborts). Nothing else is touched.
#   --yes                   auto-confirm the --clean prompt (does NOT bypass
#                           key validation)
#   --skip-build            scaffold only; skip the docker image build + smoke tests
#
# AFK mode (--afk, spec §4): stock `sandcastle init` output + exactly one
# 6-item parameterization pass on main.mts (thinking-as-model-suffix,
# maxIterations 3, merge-to-head, docker({imageName}), host-env deletion
# guard, errored-turn exit guard #18) — no other machinery (ADR-0003). Init runs in a scratch dir and its
# own files are copied in: the §6 .env gate creates .sandcastle/ before
# provisioning and stock scaffold refuses when that directory exists, so
# in-repo init is impossible by design (the §4 fallback, made deterministic).
# The AFK image (sandcastle:<repo>-afk) is built from Dockerfile.afk = init's
# Dockerfile + the pi package rename + a models.json COPY. The runner is
# `npm run sandcastle` (npx tsx .sandcastle/main.mts); run() never builds
# (spec §4). Day-2 entry: .sandcastle/afk.sh — the launcher this installer
# writes — is ONE command: build-if-needed (hash-gated via
# .image-build-hash-afk) then the headless queue run. The installer owns the
# install-time build; the launcher owns the run-time rebuild.
#
# Keys (docs/specs/install-refactor.md §6): .sandcastle/.env is the ONLY source.
# The installer writes it once from the canonical template (0600, gitignored)
# and validates it BEFORE provisioning anything: GREENPT_API_KEY is required in
# both modes; GH_TOKEN is required for AFK (and interactive
# --issue-tracker github-issues). Host env values are NEVER inherited — both
# runner boundaries delete these vars from the process environment.
#
# What it does:
#   1. npm-install Sandcastle + tsx + zod as repo devDependencies
#   2. Write the scaffold DIRECTLY (stock `init` is NEVER run — spec §3, so
#      AFK-owned files are never emitted on the interactive path):
#        - Dockerfile: gh baked via the exact stock githubcli apt recipe,
#          models.json COPY (generated from YOUR host ~/.pi/agent/models.json,
#          minus secrets, dir pre-created agent-owned — root-owned breaks pi at
#          startup), advisor.json COPY (secret-free), fd/ripgrep/uv baked as
#          static musl binaries so containers never do runtime downloads and
#          web_fetch has its Python runner
#        - .pi/ extensions (loose + baked npm list), .pi/agent context files,
#          SETUP_ISSUE_TRACKER.md (custom variant, only if absent)
#   4. Write .sandcastle/.env with GREENPT_API_KEY= (EMPTY on purpose: the key is
#      inherited from your shell env at launch). 0600 perms, gitignored.
#   5. Write .sandcastle/tui.mts (sandcastle interactive() entry: runs the pi TUI
#      inside the container; head strategy bind-mounts THIS working tree, and
#      ~/.agents/skills is mounted read-only so all your pi skills work) and
#      .sandcastle/pi-tui.sh (launcher). Re-running with new --model/--thinking
#      rewrites both — no image rebuild needed.
#   5b. Install pi extensions for the sandbox (rooted at .sandcastle/.pi/):
#       - loose files from ~/.pi/agent/extensions -> .sandcastle/.pi/extensions
#         (tracked in git; baked into the image AND re-synced into the container
#         at every TUI start, so edits apply without a rebuild)
#       - npm pi-packages baked into the image at build time via `pi install`
#   5c. Copy your pi context files (APPEND_SYSTEM.md, AGENTS.md) from
#       ~/.pi/agent -> .sandcastle/.pi/agent and bake them into the image at pi
#       user scope + re-sync them at every TUI start (the sandbox mirror of your
#       local setup). AFK loops use their own prompt.md instead (AFK-owned,
#       spec §5 — the interactive installer never touches it).
#   5d. REMOVED — the --gh-cli runtime mechanism is gone (spec §3): gh is baked
#       into the image via the stock githubcli apt recipe. Legacy artifacts
#       from older provisions are cleaned up on re-run.
#   6. Build the image (sandcastle docker build-image) + smoke-test pi inside it —
#      skipped automatically when neither the Dockerfile nor the baked models.json
#      changed since the last successful build (tracked via .image-build-hash)
#
#   --clean runs none of the above: it uninstalls instead — removes .sandcastle/
#   (after a confirmation prompt, unless --yes) and the devDependencies this
#   script adds (@ai-hero/sandcastle, tsx, zod), then exits. The built docker
#   image is left in place (a `docker rmi` hint is printed).
#
# Re-running is idempotent: existing .sandcastle files are kept, tui.mts +
# pi-tui.sh are regenerated (so new script features and --model/--thinking
# changes apply without a rebuild), afk.sh is regenerated on --afk runs,
# Dockerfile blocks are upgraded in place.
#
# Launch afterwards (from the repo):
#   .sandcastle/pi-tui.sh               # TUI bound to your working tree
#   .sandcastle/pi-tui.sh "some prompt" # start with an initial prompt
#   .sandcastle/pi-tui.sh -c            # continue the most recent sandbox session
#   .sandcastle/afk.sh                  # --afk mode: build-if-needed + headless ticket-queue run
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
TEMPLATE=""               # AFK-only (--template); resolved below (default: blank)
TRACKER=""                # resolved below: custom (interactive) / github-issues (AFK)
AFK=0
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
# pi context files baked into the sandbox image at user scope (see step 2d).
PI_CONFIG_FILES=(
  "APPEND_SYSTEM.md"
  "AGENTS.md"
)

REPO=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --model)           MODEL="$2"; shift 2 ;;
    --thinking)        THINKING="$2"; shift 2 ;;
    --template)        TEMPLATE="$2"; shift 2 ;;
    --issue-tracker)   TRACKER="$2"; shift 2 ;;
    --gh-cli|--greenpt-key|--use-host-key)
                       die "$1 was removed — gh is baked into the image and keys come only from .sandcastle/.env (docs/specs/install-refactor.md)" ;;
    --afk)             AFK=1; shift ;;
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

# --- mode resolution (docs/specs/install-refactor.md §2) ------------------------
if [[ "$AFK" -eq 1 ]]; then
  TRACKER="${TRACKER:-github-issues}"   # AFK default: stock tracker + gh snippet
  TEMPLATE="${TEMPLATE:-blank}"
else
  [[ -n "$TEMPLATE" ]] && die "--template is AFK-only — the interactive scaffold is installer-authored."
  TRACKER="${TRACKER:-custom}"
fi

# Image tags (spec §5/§8): neither build may clobber the other's tag.
IMAGE_NAME="$(printf '%s' "$(basename "$REPO")" | tr '[:upper:]' '[:lower:]' | sed 's/[^a-z0-9_.-]/-/g')"
IMAGE="sandcastle:$IMAGE_NAME"
IMAGE_AFK="sandcastle:${IMAGE_NAME}-afk"

# --- --clean: uninstall — remove everything the init scripts installed into the
#     repo, then exit. Removes .sandcastle/ (Dockerfile, main/tui.mts,
#     pi-tui.sh, .pi/ context + extensions, .env, models.json, sessions,
#     caches, build hash) and the devDependencies the scripts add
#     (@ai-hero/sandcastle, tsx, zod). Runs BEFORE the docker/jq checks so an
#     uninstall works even without a running daemon.
if [[ "$CLEAN" -eq 1 ]]; then
  cd "$REPO" || die "cannot enter $REPO"
  # Destructive: gate behind an explicit confirmation (skippable with --yes;
  # non-interactive callers must pass --yes so a scripted typo can't wipe
  # .env secrets / session history silently).
  NEEDS_CONFIRM=0
  [[ -d .sandcastle ]] && NEEDS_CONFIRM=1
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
# idempotently every run. .env is created from it ONCE; never overwritten.
ENV_TEMPLATE=$(cat <<'ENV_TEMPLATE_EOF'
# GreenPT (OpenAI-compatible) — REQUIRED: paste a DEDICATED low-limit key.
GREENPT_API_KEY=
# GitHub token for the in-container gh CLI — required for AFK (github-issues);
# optional interactively (only needed if you switch the tracker to github-issues).
GH_TOKEN=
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
printf '%s\n' "$ENV_TEMPLATE" > "$ENV_EXAMPLE"   # idempotent rewrite, no secrets
touch "$ENV_DIR/.gitignore"
grep -q '^\.env$' "$ENV_DIR/.gitignore" 2>/dev/null || printf '%s\n' '.env' >> "$ENV_DIR/.gitignore"
grep -q '^pi-sessions/$' "$ENV_DIR/.gitignore" 2>/dev/null || printf '%s\n' 'pi-sessions/' >> "$ENV_DIR/.gitignore"
grep -q '^\.image-build-hash$' "$ENV_DIR/.gitignore" 2>/dev/null || printf '%s\n' '.image-build-hash' >> "$ENV_DIR/.gitignore"
grep -q '^\.image-build-hash-afk$' "$ENV_DIR/.gitignore" 2>/dev/null || printf '%s\n' '.image-build-hash-afk' >> "$ENV_DIR/.gitignore"

# Validation matrix (spec §6): required = GREENPT_API_KEY (both modes) +
# GH_TOKEN (AFK; interactive only with --issue-tracker github-issues). Missing,
# empty, or PASTE_* placeholder values all fail. Values are never echoed.
# NB: the || true covers the no-matching-line case (older .env predating a
# template key) — under pipefail it would otherwise kill the script silently
# instead of reaching the missing-key die below.
env_value_of() { grep -E "^$1=" "$ENV_FILE" 2>/dev/null | tail -n 1 | cut -d= -f2- || true; }
MISSING_KEYS=""
for REQ_KEY in GREENPT_API_KEY GH_TOKEN; do
  if [[ "$REQ_KEY" == "GH_TOKEN" && "$AFK" -eq 0 && "$TRACKER" != "github-issues" ]]; then
    continue   # optional in this configuration
  fi
  REQ_VAL="$(env_value_of "$REQ_KEY")"
  if [[ -z "$REQ_VAL" || "$REQ_VAL" == PASTE_* ]]; then
    MISSING_KEYS="$MISSING_KEYS $REQ_KEY"
  fi
done
if [[ -n "$MISSING_KEYS" ]]; then
  die "Missing required key(s) in $ENV_FILE:$MISSING_KEYS
Edit the file (0600, gitignored), paste a dedicated low-limit key after each
'KEY=' line, then re-run this installer. Nothing has been provisioned yet."
fi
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
# bash 3.2-safe: keep the regex in a variable (unquoted expansions in [[ =~ ]] are not split)
APIKEY_RE='^\$\{?[A-Za-z_][A-Za-z0-9_]*\}?$'
[[ "$APIKEY_REF" =~ $APIKEY_RE ]] \
  || die "Your models.json greenpt.apiKey is NOT an env-var reference (got: <redacted non-ref value>).
Refusing to continue: bake env-var references into images, never literal keys.
Fix ~/.pi/agent/models.json to \"apiKey\": \"\${GREENPT_API_KEY}\" — the key value goes in .sandcastle/.env."
KEY_VAR_NAME="$(printf '%s' "$APIKEY_REF" | sed -E 's/^\$\{?([A-Za-z_][A-Za-z0-9_]*).*/\1/')"
BASE_URL="$(jq -r '.providers.greenpt.baseUrl' "$MODELS_SRC")"
info "GreenPT endpoint: $BASE_URL (key arrives via env var $KEY_VAR_NAME at request time)"

cd "$REPO"

# --- secret-literal gate (spec §8): generated runner files must never carry
# --- key material — they are re-buildable, committed artifacts. Patterns are
# --- deliberately broad (any provider's common token shapes).
secret_literal_gate() {
  local f
  for f in "$@"; do
    [[ -f "$f" ]] || continue
    if grep -Eq 'sk-[A-Za-z0-9]{8}|ghp_[A-Za-z0-9]{8}|github_pat_[A-Za-z0-9_]{8}|xox[bap]-[A-Za-z0-9]|AKIA[0-9A-Z]{16}' "$f"; then
      die "SECRET LITERAL detected in $f — generated files must reference env vars, never key values. Remove it before building."
    fi
  done
}

# --- shared: baked models.json (REGENERATED EVERY RUN; renamed from
# --- greenpt-models.json) — spec §5: models.json is a shared file, identical
# --- content from either mode's writer. Called by both install paths.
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

# --- 1b) AFK path (docs/specs/install-refactor.md §4, ADR-0003) ------------------
# Stock posture: the AFK scaffold is stock `sandcastle init` output plus
# exactly one 6-item parameterization pass on main.mts. In-repo init can never
# run: the §6 gate creates .sandcastle/ (write-once .env) BEFORE provisioning
# and stock scaffold refuses when that directory exists — so the §4 fallback
# applies, made deterministic: the REAL stock init runs in a scratch dir
# (byte-identical output; no bespoke templates anywhere) and the AFK-owned
# files are copied in. Interactive-owned files (Dockerfile, tui.mts,
# pi-tui.sh, .pi/ dirs — §5) are never read or written here.
if [[ "$AFK" -eq 1 ]]; then
  info "AFK mode: stock init → Dockerfile.afk → 6-item pass → image $IMAGE_AFK."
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
  cp "$INIT_SC/main.mts" ".sandcastle/main.mts"
  AFK_MAIN=".sandcastle/main.mts"
  awk -v model="$MODEL" -v thinking="$THINKING" -v image="$IMAGE_AFK" '
    /^import / { seen_import=1; print; next }
    !guard_done && seen_import {
      print ""
      print "// Security guard (docs/specs/install-refactor.md §6, ADR-0002): host env"
      print "// values must NEVER reach the container — keys come only from"
      print "// .sandcastle/.env (resolveEnv reads the file first). Deleting these"
      print "// kills the only leak path: an empty .env value falling through to an"
      print "// inherited host variable."
      print "delete process.env.GREENPT_API_KEY;"
      print "delete process.env.GH_TOKEN;"
      guard_done=1
    }
    $0 == "await run({" && !run_done {
      print "const AFK_AGENT = pi(\"" model ":" thinking "\");"
      print ""
      print "const runResult = await run({"
      run_done=1; next
    }
    $0 ~ ("^  agent: pi\\(\"" model "\"\\),$") {
      print "  agent: AFK_AGENT,"
      print "  maxIterations: 3,"
      print "  branchStrategy: { type: \"merge-to-head\" },"
      agent_done=1; next
    }
    $0 == "  sandbox: docker()," {
      print "  sandbox: docker({ imageName: \"" image "\" }),"
      sandbox_done=1; next
    }
    { print }
    END {
      missing = ""
      if (!guard_done) missing = missing " env-guard"
      if (!run_done) missing = missing " run-line"
      if (!agent_done) missing = missing " agent-line/maxIterations/branchStrategy"
      if (!sandbox_done) missing = missing " sandbox-imageName"
      if (missing != "") {
        print "parameterization pass incomplete — main.mts shape drifted from the stock template; anchors missing:" missing > "/dev/stderr"
        exit 3
      }
    }
  ' "$AFK_MAIN" > "$AFK_MAIN.new" || { rm -rf "$AFK_TMP" "$AFK_MAIN.new"; die "6-item parameterization pass failed — stock main.mts shape unexpected."; }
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
             'entry.message.stopReason === "error"' "maxIterations: 3" \
             'branchStrategy: { type: "merge-to-head" }' \
             "imageName: \"$IMAGE_AFK\"" "pi(\"$MODEL:$THINKING\")" \
             "delete process.env.GREENPT_API_KEY" "delete process.env.GH_TOKEN"; do
    grep -q "$PAT" "$AFK_MAIN" || { rm -rf "$AFK_TMP"; die "pass verification failed: missing '$PAT' in main.mts"; }
  done

  # --- AFK launcher .sandcastle/afk.sh — written EVERY --afk run (like
  # --- pi-tui.sh: regenerated; hand-edits are lost). Generic tooling: parses
  # --- the image tag from main.mts (single source of truth), rebuilds only
  # --- when Dockerfile.afk/models.json changed, then execs main.mts.
  cat > .sandcastle/afk.sh <<'AFK_SH_EOF'
#!/usr/bin/env bash
# afk.sh — one command to kick off an AFK (headless) sandcastle run.
#
#   ./.sandcastle/afk.sh              # build image if needed, then run the queue
#   ./.sandcastle/afk.sh --rebuild    # force the image rebuild even if up to date
#   npm run afk                       # same as ./.sandcastle/afk.sh
#
# What it does:
#   1. Preflight: docker daemon reachable (colima), keys present in
#      .sandcastle/.env (GREENPT_API_KEY + GH_TOKEN — values never echoed),
#      prompt.md actually wired to the ticket queue.
#   2. Build the AFK sandbox image ONE-TIME / only when its inputs changed
#      (Dockerfile.afk + models.json, tracked via .sandcastle/.image-build-hash-afk
#      — same formula as bin/init-repo.sh, so the two never disagree):
#        npx @ai-hero/sandcastle docker build-image \
#          --dockerfile .sandcastle/Dockerfile.afk \
#          --image-name <the tag pinned in .sandcastle/main.mts>
#      The image tag is parsed FROM main.mts (the runner) — single source of
#      truth, so the launcher can never build a tag the run won't use.
#      followed by the compact smoke tests (pi config, gh, writability).
#   3. AFK: works the ticket queue headlessly:
#        npx tsx .sandcastle/main.mts
#      (keys come only from .sandcastle/.env; host env is never inherited —
#      main.mts deletes the leak paths itself.)
#
# Exit codes: 0 on a healthy run; non-zero on preflight/build failure or when
# main.mts's errored-turn guard (#18) trips.
set -euo pipefail

BOLD=$'\033[1m'; GREEN=$'\033[32m'; YELLOW=$'\033[33m'; RED=$'\033[31m'; OFF=$'\033[0m'
info() { printf '%s\n' "${GREEN}==>${OFF} $*"; }
warn() { printf '%s\n' "${YELLOW}WARNING:${OFF} $*" >&2; }
die()  { printf '%s\n' "${RED}ERROR:${OFF} $*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

# Print the leading comment block (the header above) as help text.
usage() { awk 'NR==1 { next } /^#/ { sub(/^# ?/, ""); print; next } { exit }' "$0"; }

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

FORCE_REBUILD=0
PASSTHROUGH=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --rebuild) FORCE_REBUILD=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) PASSTHROUGH+=("$1"); shift ;;   # forwarded to main.mts verbatim
  esac
done

# --- preflight: docker ----------------------------------------------------------
have docker || die "docker CLI not found — is colima installed? (brew install colima docker && colima start)"
docker info >/dev/null 2>&1 || die "docker daemon unreachable — is colima running? (colima start)"

# --- preflight: keys (values never echoed; same matrix as init-repo.sh) ---------
ENV_FILE=".sandcastle/.env"
[[ -f "$ENV_FILE" ]] || die "$ENV_FILE missing — copy .sandcastle/.env.example, paste a dedicated low-limit key after each 'KEY=' line (0600, gitignored), then re-run."
env_value_of() { grep -E "^$1=" "$ENV_FILE" 2>/dev/null | tail -n 1 | cut -d= -f2- || true; }
MISSING_KEYS=""
for REQ_KEY in GREENPT_API_KEY GH_TOKEN; do
  REQ_VAL="$(env_value_of "$REQ_KEY")"
  if [[ -z "$REQ_VAL" || "$REQ_VAL" == PASTE_* ]]; then
    MISSING_KEYS="$MISSING_KEYS $REQ_KEY"
  fi
done
if [[ -n "$MISSING_KEYS" ]]; then
  die "Missing required key(s) in $ENV_FILE:$MISSING_KEYS
Edit the file (0600, gitignored) and paste the key(s), then re-run."
fi
ENV_MODE="$(stat -c '%a' "$ENV_FILE" 2>/dev/null || stat -f '%Lp' "$ENV_FILE" 2>/dev/null || true)"
if [[ -n "$ENV_MODE" && "$ENV_MODE" != "600" ]]; then
  warn "$ENV_FILE is mode $ENV_MODE — keys should live at 0600 (chmod 600 $ENV_FILE)."
fi

# --- preflight: the prompt must actually work the queue --------------------------
if ! grep -q 'gh issue list' .sandcastle/prompt.md 2>/dev/null; then
  warn ".sandcastle/prompt.md has no !gh issue list snippet (blank template?) — the AFK run would start with an empty task. Wire it or edit the task first."
fi

# --- image identity: parsed from the runner, not re-derived ----------------------
# main.mts hardcodes sandbox docker({ imageName: ... }) and is regenerated by
# bin/init-repo.sh on re-provision. Parsing it here keeps ONE source of truth:
# deriving the tag from the repo dirname instead can diverge from the runner
# (renamed checkouts, worktrees, CI) and build an image the run never finds.
MAIN_MTS=".sandcastle/main.mts"
[[ -f "$MAIN_MTS" ]] || die "$MAIN_MTS missing — run bin/init-repo.sh --afk to provision."
IMAGE_AFK="$(sed -nE 's/.*imageName:[[:space:]]*"([^"]+)".*/\1/p' "$MAIN_MTS" | head -n 1)"
[[ -n "$IMAGE_AFK" ]] || die "Could not read the sandbox imageName from $MAIN_MTS — the launcher builds exactly the tag the runner uses. Re-run bin/init-repo.sh --afk or fix main.mts."
AFK_DF=".sandcastle/Dockerfile.afk"
MODELS_FILE=".sandcastle/models.json"
HASH_FILE_AFK=".sandcastle/.image-build-hash-afk"
[[ -f "$AFK_DF" ]] || die "$AFK_DF missing — this launcher only drives the AFK image (run bin/init-repo.sh --afk to provision)."
[[ -f "$MODELS_FILE" ]] || die "$MODELS_FILE missing — it is baked into the image (no secrets: apiKey is an env-var reference)."

# --- build ONE-TIME / only when inputs changed -----------------------------------
# run() never builds (spec §4): a missing/stale image would fail or silently run
# stale layers, so the launcher is the run-time build point (init-repo.sh owns
# the install-time one; both hash the same inputs so they agree).
if command -v shasum >/dev/null 2>&1; then
  IMAGE_HASH_AFK="$(cat "$AFK_DF" "$MODELS_FILE" | shasum -a 256 | awk '{print $1}')"
else
  IMAGE_HASH_AFK="$(cat "$AFK_DF" "$MODELS_FILE" | sha256sum | awk '{print $1}')"
fi

if [[ "$FORCE_REBUILD" -eq 1 ]]; then
  info "--rebuild: forcing image build."
elif docker image inspect "$IMAGE_AFK" >/dev/null 2>&1 \
     && [[ -f "$HASH_FILE_AFK" ]] \
     && [[ "$(cat "$HASH_FILE_AFK" 2>/dev/null)" == "$IMAGE_HASH_AFK" ]]; then
  info "AFK image $IMAGE_AFK is up to date — skipping build."
  info "(Force a rebuild: ./.sandcastle/afk.sh --rebuild)"
else
  if docker image inspect "$IMAGE_AFK" >/dev/null 2>&1; then
    info "Dockerfile.afk/models.json changed since the last build — rebuilding $IMAGE_AFK…"
  else
    info "Building AFK image $IMAGE_AFK (one-time; dockerfile: $AFK_DF, context: repo root)…"
  fi
  npx --yes @ai-hero/sandcastle docker build-image \
    --dockerfile "$AFK_DF" --image-name "$IMAGE_AFK"

  docker image inspect "$IMAGE_AFK" >/dev/null 2>&1 \
    || die "Built image '$IMAGE_AFK' not found — check the build output above for the actual tag."

  # Smoke tests (compact re-run of the installer's AFK set: config, pi, gh, perms).
  # Cheap insurance: a bad rebuild must fail HERE, not burn a headless run.
  APIKEY_REF="$(node -e 'const fs=require("fs");try{process.stdout.write((JSON.parse(fs.readFileSync(process.argv[1],"utf8")).providers?.greenpt?.apiKey)||"")}catch{process.exit(1)}' "$MODELS_FILE")" \
    || die "Could not read providers.greenpt.apiKey from $MODELS_FILE."
  APIKEY_RE='^\$\{?[A-Za-z_][A-Za-z0-9_]*\}?$'
  if ! [[ "$APIKEY_REF" =~ $APIKEY_RE ]]; then
    die "$MODELS_FILE greenpt.apiKey is NOT an env-var reference (literal keys must never be baked — fix to \"\${GREENPT_API_KEY}\", key value goes in $ENV_FILE)."
  fi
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
  docker run --rm --entrypoint gh --user "$(id -u):$(id -g)" -e HOME=/home/agent "$IMAGE_AFK" --version >/dev/null \
    || die "gh missing in the AFK image — github-issues cannot work. Rebuild the image."
  docker run --rm --entrypoint sh --user "$(id -u):$(id -g)" -e HOME=/home/agent "$IMAGE_AFK" \
    -c 'test -w /home/agent/.pi/agent && test -w /home/agent/.pi/agent/models.json' \
    || die "pi config dir NOT writable in the AFK image (ownership bug) — rebuild."
  docker run --rm --entrypoint pi --user "$(id -u):$(id -g)" -e HOME=/home/agent "$IMAGE_AFK" --version \
    || warn "pi --version failed inside the AFK image — inspect manually before relying on this run."

  # Hash file written ONLY after a fully verified build — a failed build leaves
  # the stale hash behind so the next invocation rebuilds.
  printf '%s\n' "$IMAGE_HASH_AFK" > "$HASH_FILE_AFK"
  info "wrote $HASH_FILE_AFK (next run skips the build)."
fi

# --- AFK: works the ticket queue headlessly --------------------------------------
info "AFK run starting (image: $IMAGE_AFK): npx tsx .sandcastle/main.mts"
exec npx --yes tsx .sandcastle/main.mts "${PASSTHROUGH[@]+"${PASSTHROUGH[@]}"}"
AFK_SH_EOF
  chmod +x .sandcastle/afk.sh

  # --- secret-literal gate over the AFK-generated files (spec §8)
  secret_literal_gate "$AFK_DF" "$AFK_MAIN" .sandcastle/prompt.md .sandcastle/afk.sh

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
      p.scripts.afk = ".sandcastle/afk.sh";
      changed = true;
      console.log("added npm script: afk");
    }
    if (changed) fs.writeFileSync("package.json", JSON.stringify(p, null, 2) + "\n");
  '

  # --- build context hygiene: --dockerfile builds use the REPO ROOT as
  # context; without a .dockerignore that ships node_modules/.git on every
  # rebuild. Create one only if absent (never touch an existing one).
  if [[ ! -f .dockerignore ]]; then
    printf '%s\n' 'node_modules' '.git' '.sandcastle/pi-sessions/' '.sandcastle/.env' > .dockerignore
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
        && warn "Dockerfile.afk/models.json changed but --skip-build is set — rebuild before the next AFK run."
    else
      die "--skip-build is set but image $IMAGE_AFK does not exist. Run once WITHOUT --skip-build (run() never builds — the installer is the sole build point)."
    fi
  elif docker image inspect "$IMAGE_AFK" >/dev/null 2>&1 \
       && [[ -f "$HASH_FILE_AFK" ]] \
       && [[ "$(cat "$HASH_FILE_AFK" 2>/dev/null)" == "$IMAGE_HASH_AFK" ]]; then
    info "AFK image $IMAGE_AFK is up to date — skipping build."
    info "(Force a rebuild: ./.sandcastle/afk.sh --rebuild)"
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

  cat <<AFK_DONE_EOF

AFK sandbox ready. Task prompt: .sandcastle/prompt.md (edit it, then commit).

  cd $REPO
  ./.sandcastle/afk.sh        # ONE command: build-if-needed + AFK queue run
  npm run afk                 # alias for ./.sandcastle/afk.sh
  npm run sandcastle          # bare runner only: npx tsx .sandcastle/main.mts (no build checks)

How it behaves:
  - Image: $IMAGE_AFK (minimal: node:22-bookworm, pi, gh, git/curl/jq —
    no extensions, context files, fd/rg/uv, or advisor.json).
  - main.mts = stock init output + the 5-item pass: model $MODEL:$THINKING,
    maxIterations 3, branchStrategy merge-to-head, sandbox pinned to
    docker({ imageName: "$IMAGE_AFK" }), and the host-env deletion guard.
    Re-running this installer REGENERATES main.mts (hand-edits are lost —
    the installer is the sole writer of the stock+pass shape).
  - Keys come only from .sandcastle/.env (GREENPT_API_KEY + GH_TOKEN,
    0600, gitignored); host env values are never inherited.
  - Issues are read from THIS repo's GitHub Issues (the label filter lives in
    prompt.md; stock template uses "Sandcastle"); completed issues are closed
    with a comment (stock github-issues wiring).
  - Rebuilds happen only when Dockerfile.afk or models.json changes
    (hash: .sandcastle/.image-build-hash-afk) — enforced at install time here
    and again at run time by ./.sandcastle/afk.sh.
AFK_DONE_EOF
  exit 0
fi

# --- 2) interactive scaffold — installer-AUTHORED, stock init is NEVER run on
# --- this path (spec §3; the AFK path above is the only init caller) ------------
# (docs/specs/install-refactor.md §3: stock init emits AFK-owned files
# (main.mts, prompt.md, SETUP_ISSUE_TRACKER.md); the interactive installer
# writes its own files directly so mode ownership stays structural.)
DF=".sandcastle/Dockerfile"
mkdir -p .sandcastle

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

- **`.env.example`** — replace the `# TODO` block with the real env var(s) your tracker needs, then tell the user to set them in `.sandcastle/.env`.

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
# --- 2b) baked models.json — shared file, generated by generate_models_file()
generate_models_file

# --- 2c) extensions: loose files into .sandcastle/.pi/extensions -----------------
# The repo dir is the source of truth for loose extension files; the image COPYs
# them (build-time baseline) and pi-tui.sh re-syncs them at every container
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

# prompt.md is AFK-OWNED (spec §5): the interactive installer never touches it.
# In a coexistence repo the AFK task prompt must survive interactive re-runs —
# it is only ever written by the AFK path (stock init template, only-if-absent).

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
# HERDR_ENV/HERDR_PANE_ID/herdr CLI — inert outside a Herdr pane.
info "Writing .sandcastle/tui.mts (model=$MODEL, thinking=$THINKING)…"
cat > .sandcastle/tui.mts <<TUI_EOF
// tui.mts — interactive pi TUI inside the Sandcastle sandbox.
// Generated by init-repo.sh. Re-run init-repo.sh with new --model/--thinking to
// regenerate. Launch via .sandcastle/pi-tui.sh (or: npx tsx .sandcastle/tui.mts).
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { interactive, pi, type AgentProvider } from "@ai-hero/sandcastle";
import { docker } from "@ai-hero/sandcastle/sandboxes/docker";

const MODEL = "$MODEL";
const THINKING = "$THINKING";

// Herdr identity (issue #20): herdr's agent prompt gate matches the pane's
// foreground process argv0 against the agent kind. Host pi shows argv0 "pi"
// (process.title), but our host-side foreground process is node/tsx/docker.
// Setting the title makes the TUI's node process match kind "pi" so that
// herdr agent prompt works on the self-reported pane. Inert elsewhere.
process.title = "pi";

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
  // pi 1.3.0 renders its working spinner outside the text grid (verified live:
  // herdr's detection buffer, --source visible, and the published manifest
  // rules never see it), so screen scraping cannot detect turns. Use the
  // repo-local session JSONL instead: the TUI persists sessions to
  // .sandcastle/pi-sessions (in-container path = repo bind mount, host
  // visible), pi appends the user message at submission and each message as
  // it completes, so a fresh mtime = a live turn. Heuristic limits: a turn
  // reads as "working" up to QUIET_MS after its last append, and model
  // latency longer than QUIET_MS mid-turn can read as idle.
  const QUIET_MS = 8000;
  const working = (): boolean => {
    try {
      let newest = 0;
      for (const f of readdirSync(".sandcastle/pi-sessions")) {
        if (!f.endsWith(".jsonl")) continue;
        const m = statSync(".sandcastle/pi-sessions/" + f).mtimeMs;
        if (m > newest) newest = m;
      }
      return newest > 0 && Date.now() - newest < QUIET_MS;
    } catch {
      return false;
    }
  };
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
  sandbox: docker({ mounts: skillsMounts }),
    hooks: piSyncHooks,
    env: passthroughEnv,
    ...(initialPrompt ? { prompt: initialPrompt } : {}),
  });
} finally {
  stopHerdrBridge?.();
}
TUI_EOF

info "Writing .sandcastle/pi-tui.sh (launcher)…"
cat > .sandcastle/pi-tui.sh <<'LAUNCHER_EOF'
#!/usr/bin/env bash
#
# pi-tui.sh — launch the pi agent TUI inside this repo's Sandcastle sandbox.
# Generated by init-repo.sh (re-run init-repo.sh to regenerate tui.mts defaults).
#
# Usage:
#   .sandcastle/pi-tui.sh                  # TUI, bound to your working tree
#   .sandcastle/pi-tui.sh "initial prompt" # start with an initial prompt
#   .sandcastle/pi-tui.sh -c               # continue the most recent session
#   .sandcastle/pi-tui.sh -r               # pick a session to resume
#
# The GreenPT key comes from .sandcastle/.env only (0600, gitignored).
# Run from a real terminal — the TUI needs a TTY.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

have() { command -v "$1" >/dev/null 2>&1; }
have docker || { echo "ERROR: docker CLI not found — is colima installed?" >&2; exit 1; }
docker info >/dev/null 2>&1 || { echo "ERROR: docker daemon unreachable — is colima running? (colima start)" >&2; exit 1; }

if ! grep -q '^GREENPT_API_KEY=.\+' .sandcastle/.env 2>/dev/null; then
  echo "WARNING: .sandcastle/.env has no key — pi will fail on the first request." >&2
  echo "         Paste a DEDICATED low-limit key into .sandcastle/.env (0600, gitignored)." >&2
fi

# Herdr release (issue #20): the TUI's ctrl+c teardown kills the node process
# in a way that skips every JS handler (verified: instrumented
# process.on("exit")/SIGINT handlers never fire), so release at the shell
# level instead. trap INT lets this script survive the ctrl+c that kills the
# TUI and still run the release. The shell seq (*1000+1000) always exceeds the
# bridge's Date.now() ms seqs for the same source. Non-Herdr runs keep the
# plain exec — byte-for-byte unchanged behavior.
if [ -n "${HERDR_PANE_ID:-}" ] && [ "${HERDR_ENV:-}" = 1 ] && command -v herdr >/dev/null 2>&1; then
  trap ':' INT
  npx --yes tsx .sandcastle/tui.mts "$@"
  herdr pane release-agent "$HERDR_PANE_ID" --source custom:pi-colima --agent pi \
    --seq "$(( $(date +%s) * 1000 + 1000 ))" >/dev/null 2>&1 || true
else
  exec npx --yes tsx .sandcastle/tui.mts "$@"
fi
LAUNCHER_EOF
chmod +x .sandcastle/pi-tui.sh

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
  info "--skip-build: skipping image build. Build later with:"
  info "  npx @ai-hero/sandcastle docker build-image"
  if [[ "$MODELS_CHANGED" -eq 1 ]]; then
    warn "models.json changed but --skip-build is set — rebuild the image before the next TUI session."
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
      PI_MD_SIZES+="$item=$(stat -f %z "$HOME/.pi/agent/$item" 2>/dev/null || stat -c %s "$HOME/.pi/agent/$item") "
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
KEYS_NOTE=""
if [[ "$AFK" -eq 1 || "$TRACKER" == "github-issues" ]]; then KEYS_NOTE="GH_TOKEN"; fi
cat <<NEXT_EOF

Interactive sandbox ready. Launch the pi TUI in THIS repo:

  cd $REPO
  .sandcastle/pi-tui.sh        # TUI, bound to your working tree
  .sandcastle/pi-tui.sh "fix the lint errors"   # with an initial prompt
  .sandcastle/pi-tui.sh -c     # continue your most recent sandbox session

How it behaves:
  - Re-running this script is SAFE and picks up new features: .sandcastle/tui.mts
    and .sandcastle/pi-tui.sh are regenerated (the image rebuilds only when the
    Dockerfile or baked models.json actually changed — a tui-only re-run skips it).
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

Security reminders (same posture as the AFK flow):
  - Only the key(s) in .sandcastle/.env enter the container
    (GREENPT_API_KEY${KEYS_NOTE:+ and $KEYS_NOTE}) — 0600, gitignored.
    Host env values are never inherited.
  - The container has no push credential and no SSH keys; YOU push.
  - Treat repo content as untrusted inside the sandbox; check GreenPT spend
    controls — a TUI session can burn tokens just like an AFK run.
NEXT_EOF
