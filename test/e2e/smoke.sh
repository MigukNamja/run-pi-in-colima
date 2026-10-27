#!/usr/bin/env bash
# e2e-smoke.sh — the #195 docker-gated real-provisioning smoke.
#
# The one automated exercise of the riskiest flow end to end, on a real
# daemon: bin/init-repo.sh provisions a throwaway fixture repo — §6 key gate,
# AFK + interactive slices, BOTH image builds (the installer's own smoke
# battery included) — then this script adds the checks the installer cannot
# do for itself: the rendered launchers' preflight matrix run exactly as
# bin/tui.sh runs it, and entrypoint probes into both built images
# (interactive + AFK), including the ADR-0012 credential helper answering
# github.com and refusing every other host.
#
# NOT offline — by design and explicitly: this path pulls the node base
# image, apt packages, the pi CLI and the npm dependency tree. That is why it
# is opt-in only (workflow_dispatch / manual run) and why push/PR CI remains
# byte-for-byte the offline suite. Everything the offline contract guards
# stays untouched: no secrets are consumed (key material is generated at
# runtime, never stored, never echoed), no host state is touched (HOME is a
# throwaway), and the fixture + images are removed on exit.
#
# Docker-gated: when the docker CLI or its daemon is unavailable, the smoke
# SKIPS with a named reason and exits 0 — the #191 pattern (a skip names
# itself; it never masquerades as a pass or a fail). Any other missing
# prerequisite (node, npm, git, jq) is a named failure, not a skip: they are
# basic and their absence on a host that means to run this is a setup error.
#
# Run it via test/e2e/host-wizard.sh (walks the colima steps), or directly:
#   bash test/e2e/smoke.sh
# First run costs minutes (base image pull + two image builds + npm installs).
# Success prints:  E2E SMOKE: PASS — real provisioning + preflight + probes (<N>s)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
INSTALLER="$ROOT/bin/init-repo.sh"

E2E_SKIP_REASON="skip: docker unavailable (CLI or daemon) — the E2E smoke needs a running docker (colima); see test/e2e/host-wizard.sh"

have() { command -v "$1" >/dev/null 2>&1; }

if ! have docker || ! docker info >/dev/null 2>&1; then
  printf '%s\n' "$E2E_SKIP_REASON"
  exit 0
fi

for tool in node npm npx git jq; do
  have "$tool" || { printf 'ERROR: %s not found — the E2E smoke provisions for real, so it needs the same tools as bin/init-repo.sh.\n' "$tool" >&2; exit 1; }
done

[[ -f "$INSTALLER" ]] || { printf 'ERROR: %s missing — run the smoke from a checkout of this repo.\n' "$INSTALLER" >&2; exit 1; }

START=$SECONDS
WORK="$(mktemp -d "${TMPDIR:-/tmp}/e2e-smoke.XXXXXX")"
FIXTURE="$WORK/e2e-smoke"
SMOKE_HOME="$WORK/home"
IMG_TUI=""
IMG_AFK=""
cleanup() {
  local rc=$?
  # Best-effort image removal (the builds are the expensive part; a leftover
  # tag from a crashed run would be silently REUSED by docker, not rebuilt —
  # the freshness check keys on the hash file inside the fixture, which dies
  # with it, so a leftover image must not survive the run).
  [[ -n "$IMG_TUI" ]] && docker rmi -f "$IMG_TUI" >/dev/null 2>&1 || true
  [[ -n "$IMG_AFK" ]] && docker rmi -f "$IMG_AFK" >/dev/null 2>&1 || true
  rm -rf "$WORK"
  exit $rc
}
trap cleanup EXIT INT TERM

step() { printf '[e2e] %s\n' "$*"; }
fail() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

# --- fixture: throwaway git repo + throwaway HOME (fake pi config + git identity) ---
step "1/5 fixture + throwaway HOME (fake pi provider config, generated key material)"
mkdir -p "$FIXTURE" "$SMOKE_HOME/.pi/agent"
git -C "$FIXTURE" init -q -b main

# The host config the §6 gate reads: same shape the offline suites fixture
# (keygatephase), one provider whose key is an env reference.
cat > "$SMOKE_HOME/.pi/agent/models.json" <<'JSON'
{
  "providers": {
    "greenpt": {
      "baseUrl": "https://api.greenpt.invalid/v1",
      "apiKey": "${GREENPT_API_KEY}",
      "models": [{ "id": "glm-5.3-flash" }]
    }
  }
}
JSON
# Git identity lives in the throwaway HOME (never the host's global config).
git config --file "$SMOKE_HOME/.gitconfig" user.email e2e-smoke@example.invalid
git config --file "$SMOKE_HOME/.gitconfig" user.name "E2E Smoke"

# Key material generated at RUNTIME — no secret-shaped literal ships in this
# file, nothing to leak, nothing to rotate. Random hex satisfies the gate's
# non-placeholder rule; the probes never use the values.
E2E_KEY="$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
E2E_TOKEN="$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
mkdir -p "$FIXTURE/.sandcastle"
umask 077
printf 'GREENPT_API_KEY=%s\nGH_TOKEN=%s\n' "$E2E_KEY" "$E2E_TOKEN" > "$FIXTURE/.sandcastle/.env"
umask 022

# --- provisioning: the REAL installer, both slices, both image builds ---
step "2/5 bin/init-repo.sh full provisioning (both image builds — minutes on first run)"
PROVISION_LOG="$WORK/provision.log"
if ! HOME="$SMOKE_HOME" bash "$INSTALLER" "$FIXTURE" >"$PROVISION_LOG" 2>&1; then
  tail -n 40 "$PROVISION_LOG" >&2 || true
  fail "provisioning failed — full log: $PROVISION_LOG"
fi

for artifact in bin/tui.sh bin/afk.sh .sandcastle/Dockerfile .sandcastle/Dockerfile.afk \
  .sandcastle/main.mts .sandcastle/tui.mts .sandcastle/entrypoint.sh .sandcastle/models.json \
  .sandcastle/afklock.mjs .sandcastle/afksync.mjs \
  .sandcastle/.env.example .sandcastle/SETUP_ISSUE_TRACKER.md package.json; do
  [[ -f "$FIXTURE/$artifact" ]] || fail "provisioning artifact missing: $artifact"
done
[[ -f "$FIXTURE/.sandcastle/.env" ]] || fail ".env missing after provisioning (create-once must keep it)"
step "    artifacts present (launchers, both Dockerfiles, runner files, staged models.json)"

# --- launcher preflight: the rendered launchers' gate, run exactly as they run it ---
step "3/5 launcher preflight matrix (envcheck + nodedeps, module-owned — same calls bin/tui.sh makes)"
(
  cd "$FIXTURE" || exit 1
  # shellcheck disable=SC1091
  source bin/lib/envcheck.sh || exit 1
  # shellcheck disable=SC1091
  source bin/lib/nodedeps.sh || exit 1
  env_check_permissions .sandcastle/.env || exit 1
  env_require_provider_keys .sandcastle/.env GREENPT_API_KEY || exit 1
  env_require_key .sandcastle/.env GH_TOKEN || exit 1
  env_assert_key_agreement .sandcastle/models.json GREENPT_API_KEY || exit 1
  nd_require_host_platform node_modules \
    "$(node -p 'process.platform + "-" + process.arch' 2>/dev/null || echo unknown)" "bin/tui.sh" || exit 1
) || fail "launcher preflight matrix failed on the provisioned fixture"
step "    preflight passes (0600 .env, provider keys, GH_TOKEN, agreement, node_modules platform)"

# --- entrypoint probes into BOTH built images ---
step "4/5 entrypoint probes (interactive + AFK images, runtime UID, no secrets mounted)"
# The tags the runner files pin — the single source of truth, parsed exactly
# the way the launchers parse it (image_tag_from_runner).
# shellcheck disable=SC1091
( cd "$FIXTURE" && source bin/lib/imagebuild.sh && image_tag_from_runner .sandcastle/tui.mts ) > "$WORK/img_tui" || fail "cannot parse the interactive image tag from .sandcastle/tui.mts"
# shellcheck disable=SC1091
( cd "$FIXTURE" && source bin/lib/imagebuild.sh && image_tag_from_runner .sandcastle/main.mts ) > "$WORK/img_afk" || fail "cannot parse the AFK image tag from .sandcastle/main.mts"
IMG_TUI="$(tr -d '[:space:]' < "$WORK/img_tui")"
IMG_AFK="$(tr -d '[:space:]' < "$WORK/img_afk")"
[[ -n "$IMG_TUI" && -n "$IMG_AFK" ]] || fail "empty image tag(s) from the runner files (tui: '$IMG_TUI', afk: '$IMG_AFK')"
docker image inspect "$IMG_TUI" >/dev/null 2>&1 || fail "interactive image $IMG_TUI not in the daemon after provisioning"
docker image inspect "$IMG_AFK" >/dev/null 2>&1 || fail "AFK image $IMG_AFK not in the daemon after provisioning"

UID_GID="$(id -u):$(id -g)"
probe() { # probe IMAGE SCRIPT LABEL
  docker run --rm --entrypoint sh --user "$UID_GID" -e HOME=/home/agent "$1" -c "$2" >/dev/null 2>&1 \
    || fail "$3 probe failed — inspect with: docker run --rm --entrypoint sh $1 -c '$2'"
}
for img in "$IMG_TUI" "$IMG_AFK"; do
  probe "$img" 'node -v && test -x /usr/local/bin/sandcastle-entrypoint.sh && test -w /home/agent/.pi/agent && test -w /home/agent/.sandcastle-config' \
    "common ($img): node + entrypoint wrapper + writable config"
done
probe "$IMG_TUI" 'pi --version' "interactive ($IMG_TUI): pi runs as the runtime user"
probe "$IMG_AFK" 'gh --version && [ "$(git config --system --get credential.helper)" = sandcastle ]' \
  "AFK ($IMG_AFK): gh CLI + ADR-0012 credential helper configured"
# The helper answers ONLY for github.com (offline probes: git credential fill
# never touches the network — it consults the configured helper).
probe "$IMG_AFK" 'printf "protocol=https\nhost=github.com\n\n" | GH_TOKEN=e2e-probe git credential fill | grep -q "password=e2e-probe"' \
  "AFK ($IMG_AFK): credential helper answers github.com from GH_TOKEN"
probe "$IMG_AFK" 'printf "protocol=https\nhost=example.com\n\n" | GH_TOKEN=e2e-probe git credential fill | grep -q . && exit 1 || exit 0' \
  "AFK ($IMG_AFK): credential helper stays silent for non-github hosts"
step "    probes pass on $IMG_TUI and $IMG_AFK"

step "5/5 cleanup (images rmi'd, fixture + throwaway HOME removed)"
printf 'E2E SMOKE: PASS — real provisioning + preflight + probes (%ss)\n' "$((SECONDS - START))"
