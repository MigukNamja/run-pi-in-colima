#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
INSTALLER="$ROOT/bin/init-repo.sh"

have() { command -v "$1" >/dev/null 2>&1; }
show_tail() { tail -n "${1:-40}" "$LOG" >&2 || printf 'the log tail at %s could not be read\n' "$LOG" >&2; }
show_diff() {
  local status=0
  diff -u "$1" "$2" 2>/dev/null | head -n 20 >&2 || status=$?
  [[ "$status" -le 1 ]] || printf 'the diff of %s and %s could not be rendered (exit %s)\n' "$1" "$2" "$status" >&2
}
step() { printf '[e2e] %s\n' "$*"; }
fail() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

[[ -n "${E2E_FIXTURE:-}" ]] || fail "E2E_FIXTURE is empty — the smoke hands over the provisioned fixture path; run this via test/e2e/smoke.sh"
[[ -n "${E2E_HOME:-}" ]] || fail "E2E_HOME is empty — the smoke hands over the throwaway HOME the first provisioning ran under"
[[ -n "${E2E_IMG_TUI:-}" ]] || fail "E2E_IMG_TUI is empty — the smoke hands over the built interactive image tag"
[[ -n "${E2E_IMG_AFK:-}" ]] || fail "E2E_IMG_AFK is empty — the smoke hands over the built AFK image tag"
[[ -n "${E2E_PROXY_STORE_DIR:-}" ]] || fail "E2E_PROXY_STORE_DIR is empty — the smoke migrates the fixture to the credential-proxy store (3b) and must hand the store over; in the real world the store lives in the real HOME, the throwaway HOME needs the explicit path"
if ! have docker; then
  printf 'skip: docker unavailable (CLI or daemon) — the re-provision scenario rides the docker-gated smoke, which gates docker before it; a direct replay on a docker-less host is a named skip (the #191 pattern)\n'
  exit 0
fi
[[ -d "$E2E_FIXTURE" ]] || fail "fixture not found: $E2E_FIXTURE"
[[ -d "$E2E_HOME" ]] || fail "throwaway HOME not found: $E2E_HOME"
ENVF="$E2E_FIXTURE/.sandcastle/.env"
[[ -f "$ENVF" ]] || fail "$ENVF missing — the scenario re-provisions an already-provisioned fixture; run it via test/e2e/smoke.sh"
[[ -f "$INSTALLER" ]] || fail "$INSTALLER missing — run from a checkout of this repo (the smoke does)"
for tool in node cmp diff od; do
  have "$tool" || { printf 'ERROR: %s not found — the re-provision scenario needs the same tools as the smoke.\n' "$tool" >&2; exit 1; }
done

START=$SECONDS
WORK="$(mktemp -d "${TMPDIR:-/tmp}/e2e-reprovision.XXXXXX")"
cleanup() {
  local rc=$?
  rm -rf "$WORK"
  exit $rc
}
trap cleanup EXIT INT TERM
SNAP="$WORK/snap"
LOG="$WORK/reprovision.log"

ARTIFACTS=(
  bin/tui.sh bin/afk.sh .sandcastle/Dockerfile .sandcastle/Dockerfile.afk \
  .sandcastle/main.mts .sandcastle/tui.mts .sandcastle/entrypoint.sh .sandcastle/models.json \
  .sandcastle/afklock.mjs .sandcastle/afksync.mjs \
  .sandcastle/SETUP_ISSUE_TRACKER.md package.json
)

step "1/4 snapshot the provisioned state (every checklist artifact + .env bytes + both image IDs)"
for artifact in ${ARTIFACTS[@]+"${ARTIFACTS[@]}"} .sandcastle/.env; do
  [[ -f "$E2E_FIXTURE/$artifact" ]] || fail "snapshot: $artifact missing — the fixture is not fully provisioned; run the smoke first"
  mkdir -p "$SNAP/$(dirname "$artifact")"
  cp -p "$E2E_FIXTURE/$artifact" "$SNAP/$artifact"
done
TUI_ID="$(docker image inspect --format '{{.Id}}' "$E2E_IMG_TUI" 2>/dev/null)" \
  || fail "cannot read the interactive image ID: $E2E_IMG_TUI (the smoke built it)"
AFK_ID="$(docker image inspect --format '{{.Id}}' "$E2E_IMG_AFK" 2>/dev/null)" \
  || fail "cannot read the AFK image ID: $E2E_IMG_AFK (the smoke built it)"

step "2/4 inject the create-once canary into .env (one benign line — the installer must never touch it: a stray .env is the user's file, refused at launch, never read or rewritten (#357))"
CANARY_KEY="E2E_REPROVISION_CANARY"
CANARY_VALUE="$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')"
cp -p "$ENVF" "$SNAP/env-with-canary"
printf '%s=%s\n' "$CANARY_KEY" "$CANARY_VALUE" >> "$SNAP/env-with-canary"
printf '%s=%s\n' "$CANARY_KEY" "$CANARY_VALUE" >> "$ENVF"

step "3/4 re-run bin/init-repo.sh over the same fixture + throwaway HOME (no image rebuild expected)"
REAL_DOCKER_CONFIG="${DOCKER_CONFIG:-$HOME/.docker}"
if ! DOCKER_CONFIG="$REAL_DOCKER_CONFIG" HOME="$E2E_HOME" RPI_PROXY_STORE_DIR="$E2E_PROXY_STORE_DIR" bash "$INSTALLER" "$E2E_FIXTURE" >"$LOG" 2>&1; then
  show_tail 40
  fail "re-provisioning failed — full log: $LOG"
fi

step "4/4 byte-contract (artifacts + .env with the canary; provider set unchanged; images untouched; preflight matrix)"
[[ ! -f "$E2E_FIXTURE/.sandcastle/.env.example" ]] \
  || fail ".sandcastle/.env.example exists after re-provisioning — the installer must never write a credential file (#357: deleted outright; the credential-proxy store is the one source)"
[[ ! -f "$E2E_FIXTURE/.sandcastle/.env.new" ]] \
  || fail ".sandcastle/.env.new exists after re-provisioning — the installer must never stage credential material"
for artifact in ${ARTIFACTS[@]+"${ARTIFACTS[@]}"}; do
  if ! cmp -s "$SNAP/$artifact" "$E2E_FIXTURE/$artifact"; then
    printf 'ERROR: re-provisioning clobbered %s — diff (- snapshot, + re-provisioned):\n' "$artifact" >&2
    show_diff "$SNAP/$artifact" "$E2E_FIXTURE/$artifact"
    fail "byte-contract violated: $artifact"
  fi
done
if ! cmp -s "$SNAP/env-with-canary" "$ENVF"; then
  printf 'ERROR: re-provisioning clobbered %s — the create-once canary (%s) must survive verbatim; diff (- snapshot+canary, + re-provisioned):\n' "$ENVF" "$CANARY_KEY" >&2
  show_diff "$SNAP/env-with-canary" "$ENVF"
  fail "byte-contract violated: .sandcastle/.env"
fi
if [[ -f "$E2E_PROXY_STORE_DIR/providers.json" ]]; then
  grep -q 're-synced — the credential-proxy store is live' "$LOG" \
    || { show_tail 20; fail "the re-provisioning report does not show models.json re-synced under the live credential-proxy store — the store re-derivation would be silently skipped (full log: $LOG)"; }
  grep -q 'proxy mode: provider values live in the store' "$LOG" \
    || { show_tail 20; fail "the installer's key gate did not report proxy mode — 5/6 must pass in proxy mode, not by falling through to the legacy path (full log: $LOG)"; }
else
  grep -q 'models\.json: unchanged — provider set still' "$LOG" \
    || { show_tail 20; fail "the re-provisioning report does not identify the provider set as unchanged — expected the collapsed 'models.json: unchanged' line (full log: $LOG)"; }
fi
grep -q "image $E2E_IMG_TUI is up to date — skipping build" "$LOG" \
  || fail "the interactive image was rebuilt on re-provision — inputs did not change, expected the skip line (full log: $LOG)"
grep -q "image $E2E_IMG_AFK is up to date — skipping build" "$LOG" \
  || fail "the AFK image was rebuilt on re-provision — inputs did not change, expected the skip line (full log: $LOG)"
[[ "$TUI_ID" == "$(docker image inspect --format '{{.Id}}' "$E2E_IMG_TUI" 2>/dev/null)" ]] \
  || fail "interactive image ID changed across re-provision: $E2E_IMG_TUI"
[[ "$AFK_ID" == "$(docker image inspect --format '{{.Id}}' "$E2E_IMG_AFK" 2>/dev/null)" ]] \
  || fail "AFK image ID changed across re-provision: $E2E_IMG_AFK"
for ignore in .gitignore .sandcastle/.gitignore .dockerignore .sandcastle/.dockerignore; do
  [[ -f "$E2E_FIXTURE/$ignore" ]] || continue
  dups="$(sort "$E2E_FIXTURE/$ignore" | uniq -d | awk 'NR <= 3')"
  [[ -z "$dups" ]] || fail "re-provisioning appended duplicate lines to $ignore: $(printf '%s' "$dups" | tr '\n' ' ')"
done
step "drop the create-once canary before the preflight matrix — its write-once proof is complete, and the launcher's names-only gate (#347) refuses valued non-provider lines"
if [[ -f "$ENVF" ]] && grep -qE '^[A-Za-z_][A-Za-z0-9_]*_API_KEY=' "$ENVF"; then
  sed -i.bak -E '/^[A-Za-z_][A-Za-z0-9_]*_API_KEY=/d' "$ENVF" && rm -f "$ENVF.bak"
  chmod 600 "$ENVF"
fi
umask 077
grep -v "^${CANARY_KEY}=" "$ENVF" > "$ENVF.namesonly" || fail "could not recompute .env without the canary"
mv "$ENVF.namesonly" "$ENVF"
umask 022
(
  cd "$E2E_FIXTURE" || exit 1
  export RPI_PROXY_STORE_DIR="$E2E_PROXY_STORE_DIR"
  source bin/lib/launcherlib.sh || exit 1
  launcher_preflight || exit 1
) || fail "the launcher preflight matrix failed on the re-provisioned fixture — the launcher's own ERROR lines above name the violated gate (byte-identical artifacts + unchanged config — investigate the fixture state)"

printf 'E2E REPROVISION: PASS — idempotent re-provision (%ss)\n' "$((SECONDS - START))"
