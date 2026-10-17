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
# Keys (docs/specs/install-refactor.md §6): .sandcastle/.env is the ONLY source.
# The installer writes it once from the canonical template (0600, gitignored)
# and validates it BEFORE provisioning anything: GREENPT_API_KEY is required in
# both modes; GH_TOKEN is required for AFK (and interactive
# --issue-tracker github-issues). Host env values are NEVER inherited — both
# runner boundaries delete these vars from the process environment.
#
# What it does:
#   1. npm-install Sandcastle + tsx + zod as repo devDependencies
#   2. npx @ai-hero/sandcastle init (agent=pi, sandbox=docker) — skipped when
#      .sandcastle already exists (e.g. the repo was set up by afk-init-repo.sh)
#   3. Patch .sandcastle/Dockerfile:
#        - @mariozechner/pi-coding-agent (deprecated) -> @earendil-works/pi-coding-agent
#        - COPY greenpt-models.json -> /home/agent/.pi/agent/models.json, with the
#          dir pre-created agent-owned (root-owned breaks pi at startup) and the
#          models generated from YOUR host ~/.pi/agent/models.json, minus secrets
#        - bake the tools pi expects (fd, ripgrep, uv as static musl binaries in
#          /home/agent/.pi/agent/bin + /usr/local/bin symlinks) so containers
#          never do runtime downloads and web_fetch has its Python runner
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
#       local setup). The scaffold's prompt.md (AFK-only) is removed.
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
# changes apply without a rebuild), Dockerfile blocks are upgraded in place.
#
# Launch afterwards (from the repo):
#   .sandcastle/pi-tui.sh               # TUI bound to your working tree
#   .sandcastle/pi-tui.sh "some prompt" # start with an initial prompt
#   .sandcastle/pi-tui.sh -c            # continue the most recent sandbox session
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
# NOTE: the --gh-cli flag is REMOVED (spec §2 — gh is baked into the image;
# mechanism deletion lands in ticket #13). GH_CLI stays 0 so the legacy
# cleanup branch below strips artifacts from older provisions on re-run.
GH_CLI=0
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
#     pi-tui.sh, .pi/ context + extensions, .env, greenpt-models.json, sessions,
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

# Validation matrix (spec §6): required = GREENPT_API_KEY (both modes) +
# GH_TOKEN (AFK; interactive only with --issue-tracker github-issues). Missing,
# empty, or PASTE_* placeholder values all fail. Values are never echoed.
env_value_of() { grep -E "^$1=" "$ENV_FILE" 2>/dev/null | tail -n 1 | cut -d= -f2-; }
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

# --- AFK scaffold generation lands in ticket #14 (B3) ----------------------------
if [[ "$AFK" -eq 1 ]]; then
  info "AFK mode: flags + key gate OK (template=$TEMPLATE, tracker=$TRACKER)."
  die "AFK scaffold generation is not implemented yet — ticket #14 (B3). Nothing was written."
fi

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

# --- 2) sandcastle init (non-interactive) --------------------------------------
DF=".sandcastle/Dockerfile"
if [[ -f "$DF" ]]; then
  warn ".sandcastle scaffold already exists — leaving it in place, only patching."
else
  # NOTE (ticket #13/B2): the interactive path stops running stock init
  # entirely — it writes its scaffold directly. Until then, init still runs
  # with the historical default template; --template (AFK-only) never
  # reaches the interactive path.
  info "Running: npx @ai-hero/sandcastle init (agent=pi, sandbox=docker, template=simple-loop, tracker=$TRACKER)…"
  npx --yes @ai-hero/sandcastle init \
    --agent pi \
    --model "$MODEL" \
    --sandbox docker \
    --template simple-loop \
    --issue-tracker "$TRACKER" \
    --build-image false \
    --install-template-deps true
fi

[[ -f "$DF" ]] || die "No .sandcastle/Dockerfile — this scaffold expects the docker sandbox provider."

# --- 2b) baked GreenPT models.json (REGENERATED EVERY RUN) -----------------------
# Idempotency: always re-derive from the host config so a re-run picks up models
# you added to ~/.pi/agent/models.json since the last run. Same literal-key
# validation as the host-side safety check (defense-in-depth).
MODELS_BAKED=".sandcastle/greenpt-models.json"
MODELS_CHANGED=0
jq '{providers: {greenpt: .providers.greenpt}}' "$MODELS_SRC" > "$MODELS_BAKED.new"
if grep -Eq '(sk-[A-Za-z0-9]|api[_-]?key"[[:space:]]*:[[:space:]]*"[^$])' "$MODELS_BAKED.new"; then
  rm -f "$MODELS_BAKED.new"
  die "Generated greenpt-models.json looks like it contains a literal key — aborted."
fi
if [[ -f "$MODELS_BAKED" ]] && cmp -s "$MODELS_BAKED" "$MODELS_BAKED.new"; then
  rm -f "$MODELS_BAKED.new"
  info "greenpt-models.json: matches host config (unchanged)"
else
  if [[ -f "$MODELS_BAKED" ]]; then
    MODELS_CHANGED=1
    info "greenpt-models.json: host config changed — image rebuild required"
  else
    info "greenpt-models.json: generated from host config"
  fi
  mv "$MODELS_BAKED.new" "$MODELS_BAKED"
fi

# --- 2c) extensions: loose files into .sandcastle/.pi/extensions -----------------
# The repo dir is the source of truth for loose extension files; the image COPYs
# them (build-time baseline) and pi-tui.sh re-syncs them at every container
# start (freshness without a rebuild). npm-packaged extensions can't be file-
# copied (their node_modules deps live in pi's package root) — those are baked
# in the Dockerfile block in step 3d. Re-runs refresh the listed items without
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

# prompt.md drives the AFK unattended loop only — tui.mts never reads it.
# Remove it so the repo doesn't advertise a flow this script doesn't set up.
# (afk-init-repo.sh in a FRESH repo regenerates it via sandcastle init.)
if [[ -f .sandcastle/prompt.md ]]; then
  rm -f .sandcastle/prompt.md
  info "removed .sandcastle/prompt.md (AFK-only scaffold file; the TUI uses your .pi context instead)"
fi

# --- 3) patch Dockerfile -------------------------------------------------------
# 3a) deprecated package -> current one (npm: "please use @earendil-works/pi-coding-agent")
if grep -q '@mariozechner/pi-coding-agent' "$DF"; then
  if sed --version >/dev/null 2>&1; then sed -i 's|@mariozechner/pi-coding-agent|@earendil-works/pi-coding-agent|g' "$DF"
  else sed -i '' 's|@mariozechner/pi-coding-agent|@earendil-works/pi-coding-agent|g' "$DF"; fi
  info "Dockerfile: switched pi package to @earendil-works/pi-coding-agent"
fi
grep -q '@earendil-works/pi-coding-agent' "$DF" \
  || warn "Dockerfile has no pi install line — check it manually."

# 3b) Upgrade path: Dockerfiles provisioned by older script versions COPY the
#     models.json without pre-creating an agent-owned /home/agent/.pi/agent —
#     COPY then creates that directory ROOT-owned, pi can't write auth.json at
#     startup, models.json fails to load and the greenpt provider silently
#     disappears in the container. Two historical block styles are rewritten:
#     (1) plain COPY + 'chown agent:agent … || true' (afk-init-repo.sh),
#     (2) 'mkdir && chown -R agent:agent' + 'COPY --chown=agent:agent' (early
#     init-repo.sh — an "agent" GROUP never exists, so that chown hard-fails).
if grep -q '^RUN chown agent:agent /home/agent/.pi/agent/models.json || true$' "$DF" \
  || grep -q '^RUN mkdir -p /home/agent/.pi/agent && chown -R agent:agent /home/agent/.pi$' "$DF"; then
  awk '
    /^COPY greenpt-models\.json \/home\/agent\/\.pi\/agent\/models\.json$/ {
      print "RUN mkdir -p /home/agent/.pi/agent"
      print "COPY greenpt-models.json /home/agent/.pi/agent/models.json"
      print "RUN chown -R \"$AGENT_UID:$AGENT_GID\" /home/agent/.pi"
      next
    }
    /^COPY --chown=agent:agent greenpt-models\.json \/home\/agent\/\.pi\/agent\/models\.json$/ {
      print "COPY greenpt-models.json /home/agent/.pi/agent/models.json"
      print "RUN chown -R \"$AGENT_UID:$AGENT_GID\" /home/agent/.pi"
      next
    }
    /^RUN chown agent:agent \/home\/agent\/\.pi\/agent\/models\.json \|\| true$/ { next }
    /^RUN mkdir -p \/home\/agent\/\.pi\/agent && chown -R agent:agent \/home\/agent\/\.pi$/ {
      print "RUN mkdir -p /home/agent/.pi/agent"; next
    }
    { print }
  ' "$DF" > "$DF.tmp" && mv "$DF.tmp" "$DF"
  info "Dockerfile: upgraded greenpt block (agent-owned .pi/agent dir — pi must be able to write auth.json)"
fi

# 3c) GreenPT provider config baked into the image (NO secrets — see safety check above)
#     Skipped when the block is already there (e.g. afk-init-repo.sh ran first).
if ! grep -q 'greenpt-models.json /home/agent/.pi/agent/models.json' "$DF"; then
  BLOCK=$(cat <<'BLOCK_EOF'
# >>> pi-tui greenpt (added by init-repo.sh) >>>
# pi provider config for GreenPT (OpenAI-compatible). The API key is NOT in the
# image: pi interpolates ${GREENPT_API_KEY} from the container env at request time.
# The dir must pre-exist AND be agent-owned: a root-owned /home/agent/.pi/agent
# blocks pi's auth.json write at startup, which makes models.json fail to load
# entirely. Numeric IDs: the scaffold renames the node user's GID without
# creating an "agent" group, so chown agent:agent would fail.
RUN mkdir -p /home/agent/.pi/agent
COPY greenpt-models.json /home/agent/.pi/agent/models.json
RUN chown -R "$AGENT_UID:$AGENT_GID" /home/agent/.pi
# <<< pi-tui greenpt <<<
BLOCK_EOF
)
  if PI_GREENPT_BLOCK="$BLOCK" awk '
      { print }
      /RUN npm install -g @earendil-works\/pi-coding-agent/ && !done { print ENVIRON["PI_GREENPT_BLOCK"]; done=1 }
      END { exit (done ? 0 : 42) }
    ' "$DF" > "$DF.tmp"; then
    mv "$DF.tmp" "$DF"
    info "Dockerfile: added greenpt models.json COPY block"
  else
    rm -f "$DF.tmp"
    warn "Could not find the pi npm-install line in the Dockerfile — add the COPY block manually:"
    printf '%s\n' "$BLOCK" | sed 's/^/    /'
  fi
else
  info "Dockerfile: greenpt block already present"
fi

# 3d) Extensions block: loose files (COPY'd from the build context, which IS
#     .sandcastle/) + npm pi-packages (installed at build time via pi's own
#     package manager — their deps must come from the registry). Inserted AFTER
#     the scaffold's USER line so everything runs as the agent user:
#     mkdir -p pre-creates agent-owned parents (so COPY --chown + pi install
#     never fight root ownership), pi install writes user-scoped settings +
#     pi's npm package root. Re-runs REPLACE the block so list changes apply.
if grep -q 'pi-tui extensions' "$DF"; then
  awk '
    /^# >>> pi-tui extensions \(added by init-repo\.sh\) >>>/ { skip=1; next }
    /^# <<< pi-tui extensions <<</ { skip=0; next }
    !skip { print }
  ' "$DF" > "$DF.tmp" && mv "$DF.tmp" "$DF"
  info "Dockerfile: replacing existing extensions block"
fi
NPM_LIST=$(printf '"%s" ' ${NPM_EXTENSIONS[@]+"${NPM_EXTENSIONS[@]}"})
# NOTE: the block is written to a temp file and read back — a quoted heredoc
# nested inside $( ) gets its body tokenized by bash, and the Dockerfile RUN's
# case/esac + parentheses then break parsing. Plain heredoc-to-file avoids it.
EXT_BLOCK_TMP="$(mktemp)"
cat > "$EXT_BLOCK_TMP" <<'EXT_EOF'
# >>> pi-tui extensions (added by init-repo.sh) >>>
# Extensions baked into the image at pi user scope. The COPY is the baseline
# (also covers non-TUI flows); pi-tui.mts additionally re-syncs the loose
# files from the mounted repo at every container start. The second COPY
# brings the pi context files (APPEND_SYSTEM.md / AGENTS.md) into pi user
# scope — the sandbox mirror of your local ~/.pi/agent setup.
RUN mkdir -p /home/agent/.pi/agent
COPY --chown=${AGENT_UID}:${AGENT_GID} .pi/extensions/ /home/agent/.pi/agent/extensions/
COPY --chown=${AGENT_UID}:${AGENT_GID} .pi/agent/ /home/agent/.pi/agent/
RUN cd /home/agent && for p in __NPM_EXTENSIONS__; do pi install "npm:$p" --no-approve || exit 1; done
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
# <<< pi-tui extensions <<<
EXT_EOF
EXT_BLOCK="$(cat "$EXT_BLOCK_TMP")"
rm -f "$EXT_BLOCK_TMP"
EXT_BLOCK=${EXT_BLOCK/__NPM_EXTENSIONS__/$NPM_LIST}
if PI_EXT_BLOCK="$EXT_BLOCK" awk '
    { print }
    /^USER \$\{AGENT_UID\}:\$\{AGENT_GID\}$/ && !done { print ENVIRON["PI_EXT_BLOCK"]; done=1 }
    END { exit (done ? 0 : 42) }
  ' "$DF" > "$DF.tmp"; then
  mv "$DF.tmp" "$DF"
  info "Dockerfile: extensions block written (COPY .pi/extensions + .pi/agent context files + pi install for ${#NPM_EXTENSIONS[@]} npm packages + fd/rg/uv tools)"
else
  rm -f "$DF.tmp"
  warn "Could not find the scaffold USER line in the Dockerfile — add the extensions block manually (after USER, before ENTRYPOINT):"
  printf '%s\n' "$EXT_BLOCK" | sed 's/^/    /'
fi

# --- 3e) gh CLI in the sandbox (opt-in via --gh-cli; default: none) -------------
# gh is NEVER baked into the image (a baked gh means a rebuild on every gh
# release): a runtime installer is written into the repo and wired as an
# onSandboxReady hook in tui.mts below; a Dockerfile ENV block puts pi's
# agent-owned tool dir on PATH. The hook is NON-FATAL on failure (a failing
# onSandboxReady hook aborts the whole sandbox start — wrong for a transient
# download error). Sandcastle's default hook timeout is 60s; a first-run gh
# download can be slower, so this hook gets 5 minutes.
GH_INSTALLER=".sandcastle/install-gh-cli.sh"
GH_HOOK_BLOCK=""
GH_READY_NOTE=""
if false; then   # --gh-cli flag REMOVED (spec §2): the installer branch below is dead.
                 # Kept until ticket #13 deletes the whole mechanism; the else
                 # branch (legacy-artifact cleanup) is what always runs now.
  info "Writing $GH_INSTALLER (runtime gh installer — runs INSIDE the container at start)…"
  cat > "$GH_INSTALLER" <<'GH_INSTALLER_EOF'
#!/bin/sh
# install-gh-cli.sh — install the GitHub CLI into the running sandbox.
# Generated by afk-init-repo.sh / init-repo.sh (--gh-cli). Runs INSIDE the
# container via the onSandboxReady hook at every container start.
#
# gh is deliberately NOT baked into the image (a baked gh means an image
# rebuild on every gh release). Instead: resolve the latest release, download
# the tarball into the repo mount (gitignored .sandcastle/.cache/gh — it
# survives across ephemeral containers, so repeat starts only re-extract), and
# extract the binary into pi's agent-owned tool dir /home/agent/.pi/agent/bin
# (put on PATH by the Dockerfile ENV block the init scripts add).
#
# Network policy: fresh downloads are checksum-verified against the release's
# checksums.txt. Offline WARM starts (cache populated) work with NO GitHub API
# call — the version is derived from the newest cached tarball. Offline COLD
# starts (empty cache) exit 1; the hook is non-fatal, so the run continues
# without gh. Re-run the init script WITHOUT --gh-cli to remove all of this.
set -eu

BIN=/home/agent/.pi/agent/bin
REPO_DIR=$(cd "$(dirname "$0")/.." && pwd)
CACHE="$REPO_DIR/.sandcastle/.cache/gh"

# Already resolvable (on PATH, or installed earlier in this container)? Done.
command -v gh >/dev/null 2>&1 && exit 0
[ -x "$BIN/gh" ] && exit 0

ARCH=amd64
[ "$(uname -m)" = "aarch64" ] && ARCH=arm64

mkdir -p "$BIN" "$CACHE"

# Best-effort resolve of the latest release — tolerant of no network and of
# GitHub's unauthenticated API rate limit (60/h per IP): any failure leaves
# VER empty and the newest cached tarball is used instead.
VER="$(curl -fsSL --connect-timeout 10 --max-time 20 https://api.github.com/repos/cli/cli/releases/latest 2>/dev/null | jq -r '.tag_name // empty' 2>/dev/null | sed 's/^v//')" || VER=""

# verify <tarball> <filename> <version> — sha256-check against checksums.txt.
verify() {
  _t="$1" _f="$2" _v="$3"
  _csum="$(curl -fsSL --connect-timeout 10 --max-time 20 "https://github.com/cli/cli/releases/download/v${_v}/gh_${_v}_checksums.txt" 2>/dev/null)" \
    || { echo "install-gh-cli.sh: checksums.txt unavailable — proceeding WITHOUT verification" >&2; return 0; }
  _want="$(printf '%s\n' "$_csum" | grep -F "  ${_f}" | awk '{print $1}')"
  [ -n "$_want" ] || { echo "install-gh-cli.sh: ${_f} not listed in checksums.txt — aborting" >&2; return 1; }
  if command -v sha256sum >/dev/null 2>&1; then
    _got="$(sha256sum "$_t" | awk '{print $1}')"
  else
    _got="$(shasum -a 256 "$_t" | awk '{print $1}')"
  fi
  [ "$_got" = "$_want" ] || { echo "install-gh-cli.sh: CHECKSUM MISMATCH for ${_f} — aborting" >&2; return 1; }
  echo "install-gh-cli.sh: checksum OK for ${_f}"
}

# extract <tarball> <version>
extract() {
  _t="$1" _v="$2"
  _work="$CACHE/gh_${_v}_linux_${ARCH}"
  rm -rf "$_work"
  tar xzf "$_t" -C "$CACHE" || { rm -rf "$_work"; return 1; }
  install -m 0755 "$_work/bin/gh" "$BIN/gh" || { rm -rf "$_work"; return 1; }
  rm -rf "$_work"
}

TARBALL=""
if [ -n "$VER" ]; then
  TARBALL="gh_${VER}_linux_${ARCH}.tar.gz"
  if [ ! -f "$CACHE/$TARBALL" ]; then
    echo "install-gh-cli.sh: downloading gh v${VER} (linux/${ARCH})…"
    # --max-time keeps a stalled download inside the hook's 300s timeout, so it
    # fails via curl's exit code (caught by the hook's || fallback) instead of
    # being killed by sandcastle (which would bypass the non-fatal fallback).
    if curl -fsSL --connect-timeout 15 --max-time 240 -o "$CACHE/$TARBALL.part" "https://github.com/cli/cli/releases/download/v${VER}/${TARBALL}"; then
      mv "$CACHE/$TARBALL.part" "$CACHE/$TARBALL"
      verify "$CACHE/$TARBALL" "$TARBALL" "$VER" || exit 1
    else
      rm -f "$CACHE/$TARBALL.part"
      echo "install-gh-cli.sh: download failed — falling back to the newest cached release" >&2
      TARBALL=""
    fi
  fi
fi

# Offline / rate-limited / download failed: use the newest tarball already in
# the cache (version derived from its filename — no GitHub API needed).
if [ -z "$TARBALL" ]; then
  TARBALL="$(ls -1 "$CACHE" 2>/dev/null | grep -E "^gh_[0-9][0-9.]*_linux_${ARCH}\.tar\.gz$" | sort -V | tail -n 1)"
  [ -n "$TARBALL" ] || {
    echo "install-gh-cli.sh: cannot resolve a gh version (no network + empty cache) — continuing without gh" >&2
    exit 1
  }
  VER="$(printf '%s\n' "$TARBALL" | sed "s/^gh_\(.*\)_linux_${ARCH}\.tar\.gz$/\1/")"
  echo "install-gh-cli.sh: using cached gh v${VER} (latest could not be resolved)"
fi

extract "$CACHE/$TARBALL" "$VER" || { echo "install-gh-cli.sh: extract failed — continuing without gh" >&2; exit 1; }

# Keep only the two most recent cached tarballs.
ls -1t "$CACHE"/gh_*_linux_*.tar.gz 2>/dev/null | tail -n +3 | xargs -r rm -f || true

"$BIN/gh" --version
echo "install-gh-cli.sh: gh v${VER} installed to $BIN/gh"
GH_INSTALLER_EOF
  chmod +x "$GH_INSTALLER"
  grep -q '^\.cache/$' .sandcastle/.gitignore 2>/dev/null || printf '%s\n' '.cache/' >> .sandcastle/.gitignore

  # Dockerfile: prepend pi's tool dir to PATH (gh itself is NOT baked — the
  # hook installs it at container start, so gh releases never need a rebuild).
  if ! grep -q 'gh-cli path' "$DF"; then
    GH_DF_BLOCK=$(cat <<'GH_DF_EOF'
# >>> gh-cli path >>>
# Runtime-installed CLIs (gh) live in pi's agent-owned tool dir — not on the
# image PATH by default. Prepend it so the agent's shell, hooks and pi's Bash
# tool resolve them. gh itself is NOT baked into the image: install-gh-cli.sh
# (onSandboxReady hook) downloads the current release at every container start,
# cached in .sandcastle/.cache/gh — gh updates never require a rebuild.
ENV PATH="/home/agent/.pi/agent/bin:${PATH}"
# <<< gh-cli path <<<
GH_DF_EOF
)
    if GH_DF_BLOCK="$GH_DF_BLOCK" awk '
        { print }
        /RUN npm install -g @earendil-works\/pi-coding-agent/ && !done { print ENVIRON["GH_DF_BLOCK"]; done=1 }
        END { exit (done ? 0 : 42) }
      ' "$DF" > "$DF.tmp"; then
      mv "$DF.tmp" "$DF"
      info "Dockerfile: added gh-cli PATH block (pi tool dir prepended to PATH)"
    else
      rm -f "$DF.tmp"
      warn "Could not find the pi npm-install line in the Dockerfile — add the PATH block manually:"
      printf '%s\n' "$GH_DF_BLOCK" | sed 's/^/    /'
    fi
  else
    info "Dockerfile: gh-cli PATH block already present"
  fi

  # Extra onSandboxReady entry spliced into the generated tui.mts below.
  GH_HOOK_BLOCK='
      {
        command:
          "sh /home/agent/workspace/.sandcastle/install-gh-cli.sh || " +
          "echo \"WARNING: gh CLI install failed — continuing without it\" >&2",
        timeoutMs: 300_000,
      },'
  GH_READY_NOTE="  - gh CLI (--gh-cli): NOT baked into the image — installed at container start
    from the latest release into pi's tool dir (cached in gitignored
    .sandcastle/.cache/gh, so repeat starts only re-extract). Re-run without
    --gh-cli to remove it."
  if [[ "$SKIP_BUILD" -eq 1 ]]; then
    info "note: the Dockerfile PATH block takes effect on the next image build — rebuild before your next run."
  fi
else
  # Default (no --gh-cli): remove leftovers from a previous --gh-cli run.
  if [[ -f "$GH_INSTALLER" ]] || grep -q 'gh-cli path' "$DF" 2>/dev/null \
     || grep -q 'install-gh-cli.sh' .sandcastle/main.mts 2>/dev/null; then
    rm -f "$GH_INSTALLER"
    rm -rf .sandcastle/.cache/gh
    if grep -q 'gh-cli path' "$DF"; then
      awk '
        /^# >>> gh-cli path >>>/ { skip=1; next }
        /^# <<< gh-cli path <<</ { skip=0; next }
        !skip { print }
      ' "$DF" > "$DF.tmp" && mv "$DF.tmp" "$DF"
      info "Dockerfile: removed gh-cli PATH block (the next rebuild picks it up)"
    fi
    if [[ -f .sandcastle/main.mts ]] && grep -q 'install-gh-cli.sh' .sandcastle/main.mts; then
      if sed --version >/dev/null 2>&1; then SED_I=(sed -i); else SED_I=(sed -i ''); fi
      "${SED_I[@]}" '/install-gh-cli\.sh/d' .sandcastle/main.mts
      info "main.mts: removed gh hook entry (left from an afk-init-repo.sh --gh-cli run)"
    fi
    info "gh CLI not enabled (--gh-cli) — removed leftover gh artifacts from a previous run"
  fi
fi

# --- 4) .env — handled by the .env gate before any docker checks (spec §6) -------

# --- 5) interactive entry (tui.mts) + launcher ----------------------------------
# Re-generated on every run so --model/--thinking changes take effect without a
# rebuild: the image only bakes provider config, never the model choice.
info "Writing .sandcastle/tui.mts (model=$MODEL, thinking=$THINKING)…"
cat > .sandcastle/tui.mts <<TUI_EOF
// tui.mts — interactive pi TUI inside the Sandcastle sandbox.
// Generated by init-repo.sh. Re-run init-repo.sh with new --model/--thinking to
// regenerate. Launch via .sandcastle/pi-tui.sh (or: npx tsx .sandcastle/tui.mts).
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { interactive, pi, type AgentProvider } from "@ai-hero/sandcastle";
import { docker } from "@ai-hero/sandcastle/sandboxes/docker";

const MODEL = "$MODEL";
const THINKING = "$THINKING";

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
      },${GH_HOOK_BLOCK}
    ],
  },
};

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

exec npx --yes tsx .sandcastle/tui.mts "$@"
LAUNCHER_EOF
chmod +x .sandcastle/pi-tui.sh

# --- 6) build + smoke test ------------------------------------------------------
IMAGE="sandcastle:$(printf '%s' "$(basename "$REPO")" | tr '[:upper:]' '[:lower:]' | sed 's/[^a-z0-9_.-]/-/g')"
HASH_FILE=".sandcastle/.image-build-hash"
# Image inputs are the Dockerfile + baked models.json only. If neither changed
# since the last SUCCESSFUL build, a re-run skips the build entirely — re-running
# this script to change --model/--thinking (tui.mts-only) never needs a rebuild.
if command -v shasum >/dev/null 2>&1; then
  IMAGE_HASH="$(cat "$DF" "$MODELS_BAKED" | shasum -a 256 | awk '{print $1}')"
else
  IMAGE_HASH="$(cat "$DF" "$MODELS_BAKED" | sha256sum | awk '{print $1}')"
fi
if [[ "$SKIP_BUILD" -eq 1 ]]; then
  info "--skip-build: skipping image build. Build later with:"
  info "  npx @ai-hero/sandcastle docker build-image"
  if [[ "$MODELS_CHANGED" -eq 1 ]]; then
    warn "greenpt-models.json changed but --skip-build is set — rebuild the image before the next TUI session."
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
    the sandbox mirrors your local agentic setup. The scaffold's prompt.md
    was AFK-only and has been removed.
  - Tools pi expects (fd, ripgrep, uv) are baked into the image as static
    musl binaries in pi's own tool dir (/home/agent/.pi/agent/bin) plus
    /usr/local/bin symlinks — no "fd not found. Downloading..." on session
    start, and web_fetch gets its Python runner (uv) out of the box. Pinned
    versions: fd 10.5.0, ripgrep 15.2.0, uv 0.13.1 — bump in the script and
    re-run to upgrade (any Dockerfile change triggers a rebuild).
${GH_READY_NOTE}
  - Sessions persist in .sandcastle/pi-sessions/ (gitignored), so -c / -r work
    across runs even though the container itself is ephemeral.
  - TUI defaults: model=$MODEL, thinking=$THINKING. Re-run this script with
    different --model/--thinking to change them — no image rebuild needed.
    (Rebuild only after Dockerfile changes: npx @ai-hero/sandcastle docker build-image)
  - The host's node_modules is visible in the container; if native modules
    misbehave (macOS <-> linux), just ask pi to run 'npm install' inside.

Security reminders (same posture as the AFK flow):
  - Only $KEY_VAR_NAME enters the container — sourced from .sandcastle/.env
    alone (0600, gitignored). Host env values are never inherited.
  - The container has no push credential and no SSH keys; YOU push.
  - Treat repo content as untrusted inside the sandbox; check GreenPT spend
    controls — a TUI session can burn tokens just like an AFK run.
NEXT_EOF
