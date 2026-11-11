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
# docker({imageName}), host-env deletion guard, config staging) followed by
# the #198 post-render wiring pass — the #189 launch guard, the #188
# afk/staging branch strategy + repo-owned end-of-run sync, and the #18
# errored-turn exit deferred until after that sync (#198: without it, every
# regeneration stripped the wiring — 6d55f9e turned main red). No other
# machinery (ADR-0003). Init runs in a scratch dir and its own
# files are copied in: the §6 key gate creates .sandcastle/ before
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
# Keys (docs/specs/install-refactor.md §6): the credential-proxy store
# (~/.sandcastle-secrets, ADR-0020) is the ONLY source. The store is written
# once by bin/bootstrap-store.sh (0600, outside the repo) and the key gate
# validates it before provisioning when it is live: every provider key the
# copied providers declare (derived from models.json by the parse owner)
# plus GH_TOKEN — every provisioning ships the AFK slice
# (github-issues tracker + bin/afk.sh). Host env values are NEVER inherited
# — both runner boundaries delete these vars from the process environment.
#
# What it does (one run, both slices):
#   1. npm-install Sandcastle + tsx + zod as repo devDependencies
#   2. Provision the AFK slice via stock `sandcastle init` (scratch dir):
#        - Dockerfile.afk: init's Dockerfile + the pi package rename + a models.json COPY
#        - main.mts: init output + the 6-item parameterization pass + the
#          #198 post-render wiring (§4)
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
#          static musl binaries so containers never do runtime downloads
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
#   4. Key gate: validates the credential-proxy store when it is live
#      (bin/bootstrap-store.sh writes it, 0600, outside the repo); absent,
#      provisioning continues and bin/tui.sh / bin/afk.sh refuse to launch
#      until the store exists.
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

usage() { awk 'NR==1 { next } /^#/ { sub(/^# ?/, ""); print; next } { exit }' "$0"; }

MODEL="glm-5.3-flash"
MODEL_EXPLICIT=0
THINKING="medium"
TEMPLATE=""
TRACKER=""
SKIP_BUILD=0
CLEAN=0
YES=0

#
PI_CONFIG_FILES=(
  "APPEND_SYSTEM.md"
  "AGENTS.md"
)

NPM_EXTENSIONS=(
  "@juicesharp/rpiv-ask-user-question"
  "@shuhaowu/pi-tps-report"
  "pi-advisor-flow"
  "pi-agentsmd"
  "pi-context-tools"
  "pi-web-access"
)
LOOSE_EXTENSIONS=(
  # fork-less (#184): the installer now PROVISIONS the fork into
  # .sandcastle/.pi/extensions/ from its own checkout when the repo has none
  # (bin/lib/interactiveslice.sh §2c-bis) — still never host-mirrored, an
  # existing fork never clobbered, a stock copy still refused, a drift from
  # the installer's copy warned.
  # skill-tool.ts is DELIBERATELY ABSENT for the same reason class (#185, the
  # #184 pattern): it is repo-owned and provisioned from the installer's own
  # checkout when the repo has none (bin/lib/interactiveslice.sh §2c-ter) —
  # the repo copy is the source of truth, so a host mirror would silently
  # overwrite repo edits. Severity is softer than the fork's: a missing shim
  # merely degrades the ported skills to read-fallbacks. prompt-history.ts
  # and subagent/ are likewise absent — repo-owned, per §2c-quater (#374).
)

REPO=""
need_value() { [[ $# -ge 2 ]] || die "$1 needs a value — run bin/init-repo.sh --help for usage."; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --model)           need_value "$@"; MODEL="$2"; MODEL_EXPLICIT=1; shift 2 ;;
    --thinking)        need_value "$@"; THINKING="$2"; shift 2 ;;
    --template)        need_value "$@"; TEMPLATE="$2"; shift 2 ;;
    --issue-tracker)   need_value "$@"; TRACKER="$2"; shift 2 ;;
    --gh-cli|--greenpt-key|--use-host-key)
                       die "$1 was removed — gh is baked into the image and keys come only from the credential-proxy store (docs/specs/install-refactor.md)" ;;
    --afk)             die "--afk was removed (#24): one installer run provisions both slices (interactive + AFK) — re-run without it. The mode choice is bin/tui.sh vs bin/afk.sh at run time." ;;
    --skip-build)      SKIP_BUILD=1; shift ;;
    --clean)           CLEAN=1; shift ;;
    --yes)             YES=1; shift ;;
    -h|--help)         usage; exit 0 ;;
    *)                 if [[ -z "$REPO" ]]; then REPO="$1"; shift; else die "Unexpected argument: $1 — run bin/init-repo.sh --help for usage."; fi ;;
  esac
done

[[ -n "$REPO" ]] || { usage; exit 1; }
[[ -d "$REPO" ]] || die "Repo directory not found: $REPO — pass the clone's directory as the only argument (bin/init-repo.sh --help for usage)."
REPO="$(cd "$REPO" && pwd)"
[[ -d "$REPO/.git" || -f "$REPO/.git" ]] || die "$REPO is not a git repository — git clone first, then re-run bin/init-repo.sh inside the clone."

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

source "$SCRIPT_DIR/lib/errtrap.sh" || { printf '%s\n' "ERROR: missing $SCRIPT_DIR/lib/errtrap.sh — re-pull (git pull) or re-clone, then re-run bin/init-repo.sh." >&2; exit 1; }
errtrap_install

source "$SCRIPT_DIR/lib/shipmanifest.sh" || { printf '%s\n' "ERROR: missing $SCRIPT_DIR/lib/shipmanifest.sh — re-pull (git pull) or re-clone, then re-run bin/init-repo.sh." >&2; exit 1; }

source "$SCRIPT_DIR/lib/dockerignore.sh"
source "$SCRIPT_DIR/lib/statsize.sh"
source "$SCRIPT_DIR/lib/humantmp.sh"
source "$SCRIPT_DIR/lib/nodedeps.sh"
source "$SCRIPT_DIR/lib/secretgate.sh"
source "$SCRIPT_DIR/lib/interactiveslice.sh"
source "$SCRIPT_DIR/lib/launchers.sh"
source "$SCRIPT_DIR/lib/modelsfile.sh"
source "$SCRIPT_DIR/lib/keygate.sh"
source "$SCRIPT_DIR/lib/clean.sh"
source "$SCRIPT_DIR/lib/imagebuild.sh"
source "$SCRIPT_DIR/lib/interactivebuild.sh"
source "$SCRIPT_DIR/lib/render.sh"
source "$SCRIPT_DIR/lib/afkslice.sh"
source "$SCRIPT_DIR/lib/gitleakspin.sh" 2>/dev/null || true


TRACKER="${TRACKER:-github-issues}"   # AFK slice default: stock tracker + gh snippet
TEMPLATE="${TEMPLATE:-blank}"

IMAGE_NAME="$(printf '%s' "$(basename "$REPO")" | tr '[:upper:]' '[:lower:]' | sed -e 's/[^a-z0-9_.-]/-/g' -e 's/^[-.]*//' | cut -c1-120)"
if [[ -z "$IMAGE_NAME" ]]; then
  die "cannot derive a docker image tag from the repo directory name '$(basename "$REPO")' — it holds no [a-z0-9_] character after sanitization; rename the directory (add a letter or digit) and re-run"
fi
IMAGE="sandcastle:$IMAGE_NAME"
IMAGE_AFK="sandcastle:${IMAGE_NAME}-afk"

if [[ "$CLEAN" -eq 1 ]]; then
  errtrap_phase "clean uninstall (--clean)"
  phase_clean
  exit 0
fi

errtrap_phase "key gate (slice ⑤)"
phase_key_gate
cd "$REPO"

if [[ -d .sandcastle/ssh ]]; then
  info "legacy .sandcastle/ssh/ deploy-key assets found (pre-ADR-0012 provision) — no longer used or mounted; safe to delete: rm -rf .sandcastle/ssh"
fi

have docker || die "docker CLI not found — is colima installed? (brew install colima docker && colima start)"
docker info >/dev/null 2>&1 || die "docker daemon unreachable — is colima running? (colima start)"

gitleakspin_report_sync || true

case "$REPO" in
  /Users/*) ;;
  *) warn "$REPO is outside /Users — colima does not share it by default."
     warn "The sandbox bind mount will be EMPTY. Move the repo under /Users (or add a colima mount)." ;;
esac
git -C "$REPO" config user.name >/dev/null 2>&1 || git config --global user.name >/dev/null 2>&1 \
  || warn "No git user.name on host — pi cannot commit inside the sandbox until one exists."

[[ "$THINKING" =~ ^(off|minimal|low|medium|high|xhigh|max)$ ]] \
  || die "Invalid --thinking '$THINKING' (expected: off|minimal|low|medium|high|xhigh|max) — re-run with one of the listed values."


HT_STATUS="$(ensure_human_tmp)" || die "could not provision tmp/ — see the error above; resolve it (permissions, disk space), then re-run bin/init-repo.sh."
case "$HT_STATUS" in
  created)  info "created tmp/ (the ephemeral shared human location — the agent places files here for you) and .gitignore ignoring it — commit .gitignore" ;;
  appended) info "added tmp/ to .gitignore (the ephemeral shared human location) — your existing lines are kept" ;;
esac

errtrap_phase "repo dependencies"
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
nd_require_host_platform node_modules "$(node -p 'process.platform + "-" + process.arch' 2>/dev/null || echo unknown)" bin/init-repo.sh

info "AFK slice: stock init → Dockerfile.afk → 6-item pass + #198 wiring → image $IMAGE_AFK."
SC_CLI="$REPO/node_modules/@ai-hero/sandcastle/dist/main.js"
[[ -f "$SC_CLI" ]] || die "@ai-hero/sandcastle not installed — the devDependencies step failed. Inspect the npm output above, fix the cause, then re-run bin/init-repo.sh."

AFK_TMP="$(mktemp -d "${TMPDIR:-/tmp}/afk-init.XXXXXX")"
if ! ( cd "$AFK_TMP" && node "$SC_CLI" init \
        --agent pi --sandbox docker --template "$TEMPLATE" \
        --issue-tracker "$TRACKER" --model "$MODEL" \
        --create-label true --build-image false --install-template-deps true ); then
  rm -rf "$AFK_TMP"
  die "stock init failed — see output above. (Every choice flag is passed; if this persists it is an installer bug.) Re-run bin/init-repo.sh; if it persists, report it with the output above."
fi
INIT_SC="$AFK_TMP/.sandcastle"
[[ -f "$INIT_SC/Dockerfile" && -f "$INIT_SC/main.mts" && -f "$INIT_SC/prompt.md" ]] \
  || { rm -rf "$AFK_TMP"; die "stock init output incomplete (missing Dockerfile/main.mts/prompt.md) — refusing. Re-run bin/init-repo.sh; if it repeats, report it with the stock-init output."; }
mkdir -p .sandcastle

errtrap_phase "models file (slice ④)"
phase_models_file

errtrap_phase "AFK slice (slice ①)"
phase_afk_slice "$INIT_SC" "$AFK_TMP"

DF=".sandcastle/Dockerfile"
mkdir -p .sandcastle

SC_DI_NEW=0
[[ -f .sandcastle/.dockerignore ]] || SC_DI_NEW=1
ensure_dockerignore .sandcastle/.dockerignore $(dockerignore_entries interactive)
if [[ "$SC_DI_NEW" -eq 1 ]]; then
  info "created .sandcastle/.dockerignore (interactive build context: .sandcastle/) — commit it"
fi

SETUP_DOC=".sandcastle/SETUP_ISSUE_TRACKER.md"
if [[ ! -f "$SETUP_DOC" ]]; then
  render_template "$SETUP_DOC" "$SCRIPT_DIR/lib/tpl/SETUP_ISSUE_TRACKER.md.tpl" \
    || die "template render failed: $SETUP_DOC (bin/lib/tpl/SETUP_ISSUE_TRACKER.md.tpl missing or corrupt?) — re-pull (git pull) and re-run bin/init-repo.sh."
  info "wrote .sandcastle/SETUP_ISSUE_TRACKER.md (custom-tracker variant)"
fi

errtrap_phase "interactive scaffold (slice ②)"
phase_interactive_scaffold

errtrap_phase "launchers (slice ③)"
phase_launchers

errtrap_phase "image build + smoke"
phase_interactive_build

print_done_banner() {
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
    pi-packages are baked into the image; a host \`pi update --extensions\`
    (or \`pi update\`) is detected at the next bin/tui.sh / bin/afk.sh start,
    which forces a cache-defeating rebuild (#153) — no hand-run command.
  - Your pi context files (APPEND_SYSTEM.md / AGENTS.md) are copied from
    ~/.pi/agent into .sandcastle/.pi/agent (tracked in git), baked into the
    image and re-synced at every TUI start — pi loads them at user scope, so
    the sandbox mirrors your local agentic setup. (AFK's prompt.md is AFK-
    owned; this installer never touches it.)
  - Tools pi expects (fd, ripgrep, uv) are baked into the image as static
    musl binaries in pi's own tool dir (/home/agent/.pi/agent/bin) plus
    /usr/local/bin symlinks — no "fd not found. Downloading..." on session
    start. uv stays baked for ad-hoc Python tooling. Pinned
    versions: fd 10.5.0, ripgrep 15.2.0, uv 0.13.1 — bump in the script and
    re-run to upgrade (any Dockerfile change triggers a rebuild).
  - Sessions persist in .sandcastle/pi-sessions/ (gitignored), so -c / -r work
    across runs even though the container itself is ephemeral.
  - TUI defaults: model=$MODEL_REF, thinking=$THINKING (qualified and
    validated against the copied provider set, #92). Re-run this script with
    different --model/--thinking to change them — no image rebuild needed.
    (Rebuild only after Dockerfile changes: npx @ai-hero/sandcastle docker build-image)
  - node_modules is ONE tree read by TWO runtimes (your host and the linux
    container), so it carries an esbuild binary for each: @esbuild/<your
    platform> AND @esbuild/linux-<vm arch>. bin/tui.sh and bin/afk.sh add a
    missing platform before every launch (offline once npm has it cached).
    Never run npm install/npm ci inside the sandbox — it prunes the other
    platform's package, and the launcher then has to re-add it.

AFK slice:
  - Image: $IMAGE_AFK (minimal: node:22-bookworm, pi, gh, git/curl/jq —
    no extensions, context files, fd/rg/uv, or advisor.json).
  - main.mts = stock init output + the 6-item pass + the #198 wiring:
    model $MODEL_REF:$THINKING
    (qualified, #92),
    maxIterations 20, the launch guard (#189), branchStrategy afk/staging
    with the repo-owned end-of-run sync (#188 — merge-to-head is gone),
    sandbox pinned to docker({ imageName: "$IMAGE_AFK" }), the host-env
    deletion guard, and the errored-turn exit deferred until after the sync
    (#18). Re-running this installer REGENERATES main.mts
    (hand-edits are lost — the installer is the sole writer of the
    stock+pass+wiring shape).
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
  - Keys come only from the credential-proxy store (~/.sandcastle-secrets,
    ADR-0020 — every key the copied providers declare, plus GH_TOKEN; 0600,
    outside the repo). Host env values are never inherited.
  - The container's ONE git credential is the repo-scoped fine-grained PAT
    (GH_TOKEN from the store's forwards.env) over HTTPS (ADR-0012): the credential
    helper + SSH→HTTPS URL rewrites are baked into the images. Nothing
    account-wide rides along — keep the PAT scoped to this repo only.
  - You still review and push deliberately — the review step is procedural
    now (the sandbox CAN push), so run git log/diff before you push.
  - Treat repo content as untrusted inside the sandbox; check your
    providers' spend controls — a TUI session can burn tokens just like an
    AFK run.
NEXT_EOF
}
print_done_banner
