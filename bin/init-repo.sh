#!/usr/bin/env bash
#
set -euo pipefail

BOLD=$'\033[1m'; DIM=$'\033[2m'; RED=$'\033[31m'; GREEN=$'\033[32m'; YELLOW=$'\033[33m'; OFF=$'\033[0m'
info() { printf '%s\n' "${GREEN}==>${OFF} $*"; errtrap_record "$*"; }
warn() { printf '%s\n' "${YELLOW}WARNING:${OFF} $*" >&2; }
have() { command -v "$1" >/dev/null 2>&1; }
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib/verdicts.sh" || { printf '%s\n' "ERROR: missing $SCRIPT_DIR/lib/verdicts.sh — re-pull (git pull) or re-clone, then re-run bin/init-repo.sh." >&2; exit 1; }
usage() { cat "$SCRIPT_DIR/lib/initrepolib/usage.txt"; }
MODEL="glm-5.3-flash"
MODEL_EXPLICIT=0
THINKING="medium"
TEMPLATE=""
TRACKER=""
SKIP_BUILD=0
CLEAN=0
YES=0
PI_CONFIG_FILES=(
  "APPEND_SYSTEM.md"
  "AGENTS.md"
)

NPM_EXTENSIONS=(
  "@shuhaowu/pi-tps-report"
  "pi-agentsmd"
  "pi-context-tools"
  "pi-web-access"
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


source "$SCRIPT_DIR/lib/errtrap.sh" || { printf '%s\n' "ERROR: missing $SCRIPT_DIR/lib/errtrap.sh — re-pull (git pull) or re-clone, then re-run bin/init-repo.sh." >&2; exit 1; }
errtrap_install

source "$SCRIPT_DIR/lib/slice/shipmanifest.sh" || { printf '%s\n' "ERROR: missing $SCRIPT_DIR/lib/slice/shipmanifest.sh — re-pull (git pull) or re-clone, then re-run bin/init-repo.sh." >&2; exit 1; }
source "$SCRIPT_DIR/lib/initrepolib/payload.sh"
source "$SCRIPT_DIR/lib/initrepolib/preflight.sh"
source "$SCRIPT_DIR/lib/initrepolib/repodeps.sh"
source "$SCRIPT_DIR/lib/initrepolib/context.sh"
source "$SCRIPT_DIR/lib/initrepolib/donesummary.sh"

source "$SCRIPT_DIR/lib/image/dockerignore.sh"
source "$SCRIPT_DIR/lib/statsize.sh"
source "$SCRIPT_DIR/lib/humantmp.sh"
source "$SCRIPT_DIR/lib/nodedeps.sh"
source "$SCRIPT_DIR/lib/secretgate.sh"
source "$SCRIPT_DIR/lib/slice/interactiveslice.sh"
source "$SCRIPT_DIR/lib/launchers.sh"
source "$SCRIPT_DIR/lib/modelsfile.sh"
source "$SCRIPT_DIR/lib/keygate.sh"
source "$SCRIPT_DIR/lib/clean.sh"
source "$SCRIPT_DIR/lib/image/imagebuild.sh"
source "$SCRIPT_DIR/lib/image/interactivebuild.sh"
source "$SCRIPT_DIR/lib/slice/render.sh"
source "$SCRIPT_DIR/lib/slice/afkslice.sh"
source "$SCRIPT_DIR/lib/gitleakspin.sh" 2>/dev/null || true
TRACKER="${TRACKER:-github-issues}"   # AFK slice default: stock tracker + gh snippet
TEMPLATE="${TEMPLATE:-blank}"
IMAGE_NAME="$(printf '%s' "$(basename "$REPO")" | tr '[:upper:]' '[:lower:]' | sed -e 's/[^a-z0-9_.-]/-/g' -e 's/^[-.]*//' | cut -c1-120)"
if [[ -z "$IMAGE_NAME" ]]; then
  die "cannot derive a docker image tag from the repo directory name '$(basename "$REPO")' — it holds no [a-z0-9_] character after sanitization; rename the directory (add a letter or digit) and re-run"
fi
IMAGE="sandcastle:$IMAGE_NAME"
IMAGE_AFK="sandcastle:${IMAGE_NAME}-afk"

initrepo_step_clean() {
if [[ "$CLEAN" -eq 1 ]]; then
  errtrap_phase "clean uninstall (--clean)"
  phase_clean
  exit 0
fi
}

initrepo_step_key_gate() {
errtrap_phase "key gate (slice ⑤)"
phase_key_gate
cd "$REPO"
}

initrepo_step_docker_probe() {
have docker || die "docker CLI not found — is colima installed? (brew install colima docker && colima start)"
docker info >/dev/null 2>&1 || die "docker daemon unreachable — is colima running? (colima start)"
}

initrepo_step_preflight() {
gitleakspin_report_sync || true
phase_preflight
}

initrepo_step_repo_deps() {
[[ "$THINKING" =~ ^(off|minimal|low|medium|high|xhigh|max)$ ]] \
  || die "Invalid --thinking '$THINKING' (expected: off|minimal|low|medium|high|xhigh|max) — re-run with one of the listed values."
HT_STATUS="$(ensure_human_tmp)" || die "could not provision tmp/ — see the error above; resolve it (permissions, disk space), then re-run bin/init-repo.sh."
case "$HT_STATUS" in
  created)  info "created tmp/ (the ephemeral shared human location — the agent places files here for you) and .gitignore ignoring it — commit .gitignore" ;;
  appended) info "added tmp/ to .gitignore (the ephemeral shared human location) — your existing lines are kept" ;;
esac
phase_repo_deps
}

initrepo_step_afk_init() {
info "AFK slice: stock init → Dockerfile.afk → 6-item pass + #198 wiring → image $IMAGE_AFK."
SC_CLI="$REPO/node_modules/@ai-hero/sandcastle/dist/main.js"
[[ -f "$SC_CLI" ]] || die "@ai-hero/sandcastle not installed — the devDependencies step failed. Inspect the npm output above, fix the cause, then re-run bin/init-repo.sh."

AFK_TMP="$(mktemp -d "${TMPDIR:-/tmp}/afk-init.XXXXXX")"
trap 'rm -rf "$AFK_TMP"' EXIT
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
}

initrepo_step_models_file() {
errtrap_phase "models file (slice ④)"
phase_models_file
}

initrepo_step_afk_slice() {
errtrap_phase "AFK slice (slice ①)"
phase_afk_slice "$INIT_SC" "$AFK_TMP"
phase_context
}

initrepo_step_scaffold() {
errtrap_phase "interactive scaffold (slice ②)"
phase_interactive_scaffold
}

initrepo_step_launchers() {
errtrap_phase "launchers (slice ③)"
phase_launchers
}

initrepo_step_image() {
errtrap_phase "image build + smoke"
phase_interactive_build
}

initrepo_step_banner() {
print_done_banner
}

INITREPO_LADDER=(
initrepo_step_clean
initrepo_step_key_gate
initrepo_step_docker_probe
initrepo_step_preflight
initrepo_step_repo_deps
initrepo_step_afk_init
initrepo_step_models_file
initrepo_step_afk_slice
initrepo_step_scaffold
initrepo_step_launchers
initrepo_step_image
initrepo_step_banner
)

initrepo_walk_ladder() {
local plan_step
for plan_step in "$@"; do
"$plan_step"
done
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
initrepo_walk_ladder "${INITREPO_LADDER[@]}"
fi
