#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
INSTALLER="$ROOT/bin/init-repo.sh"

have() { command -v "$1" >/dev/null 2>&1; }
step() { printf '[e2e] %s\n' "$*"; }
fail() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

[[ -n "${E2E_FIXTURE:-}" ]] || fail "E2E_FIXTURE is empty — the smoke hands over the provisioned fixture path; run this via test/e2e/smoke.sh"
[[ -n "${E2E_HOME:-}" ]] || fail "E2E_HOME is empty — the smoke hands over the throwaway HOME the first provisioning ran under"
[[ -n "${E2E_IMG_TUI:-}" ]] || fail "E2E_IMG_TUI is empty — the smoke hands over the built interactive image tag"
[[ -n "${E2E_IMG_AFK:-}" ]] || fail "E2E_IMG_AFK is empty — the smoke hands over the built AFK image tag"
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
  .sandcastle/.env.example .sandcastle/SETUP_ISSUE_TRACKER.md package.json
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

step "2/4 inject the create-once canary into .env (one benign line — write-once must leave it untouched)"
CANARY_KEY="E2E_REPROVISION_CANARY"
CANARY_VALUE="$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')"
cp -p "$ENVF" "$SNAP/env-with-canary"
printf '%s=%s\n' "$CANARY_KEY" "$CANARY_VALUE" >> "$SNAP/env-with-canary"
printf '%s=%s\n' "$CANARY_KEY" "$CANARY_VALUE" >> "$ENVF"

step "3/4 re-run bin/init-repo.sh over the same fixture + throwaway HOME (no image rebuild expected)"
REAL_DOCKER_CONFIG="${DOCKER_CONFIG:-$HOME/.docker}"
if ! DOCKER_CONFIG="$REAL_DOCKER_CONFIG" HOME="$E2E_HOME" bash "$INSTALLER" "$E2E_FIXTURE" >"$LOG" 2>&1; then
  tail -n 40 "$LOG" >&2 || true
  fail "re-provisioning failed — full log: $LOG"
fi

step "4/4 byte-contract (artifacts + .env with the canary; provider set unchanged; images untouched; preflight matrix)"
for artifact in ${ARTIFACTS[@]+"${ARTIFACTS[@]}"}; do
  if ! cmp -s "$SNAP/$artifact" "$E2E_FIXTURE/$artifact"; then
    printf 'ERROR: re-provisioning clobbered %s — diff (- snapshot, + re-provisioned):\n' "$artifact" >&2
    diff -u "$SNAP/$artifact" "$E2E_FIXTURE/$artifact" 2>/dev/null | head -n 20 >&2 || true
    fail "byte-contract violated: $artifact"
  fi
done
if ! cmp -s "$SNAP/env-with-canary" "$ENVF"; then
  printf 'ERROR: re-provisioning clobbered %s — the create-once canary (%s) must survive verbatim; diff (- snapshot+canary, + re-provisioned):\n' "$ENVF" "$CANARY_KEY" >&2
  diff -u "$SNAP/env-with-canary" "$ENVF" 2>/dev/null | head -n 20 >&2 || true
  fail "byte-contract violated: .sandcastle/.env"
fi
grep -q 'models\.json: unchanged — provider set still' "$LOG" \
  || { tail -n 20 "$LOG" >&2 || true; fail "the re-provisioning report does not identify the provider set as unchanged — expected the collapsed 'models.json: unchanged' line (full log: $LOG)"; }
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
  dups="$(sort "$E2E_FIXTURE/$ignore" | uniq -d | head -n 3 || true)"
  [[ -z "$dups" ]] || fail "re-provisioning appended duplicate lines to $ignore: $(printf '%s' "$dups" | tr '\n' ' ')"
done
(
  cd "$E2E_FIXTURE" || exit 1
  source bin/lib/envcheck.sh || exit 1
  source bin/lib/nodedeps.sh || exit 1
  KEYS="$(node -p 'const d=JSON.parse(require("fs").readFileSync(".sandcastle/models.json","utf8"));const k=[];for(const p of Object.values(d.providers||{})){const m=typeof p.apiKey==="string"?p.apiKey.match(/^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/):null;if(m)k.push(m[1])}k.join(" ")')" || exit 1
  env_check_permissions .sandcastle/.env || exit 1
  env_require_provider_keys .sandcastle/.env $KEYS || exit 1
  env_require_key .sandcastle/.env GH_TOKEN || exit 1
  env_assert_key_agreement .sandcastle/models.json $KEYS || exit 1
  nd_require_host_platform node_modules \
    "$(node -p 'process.platform + "-" + process.arch' 2>/dev/null || echo unknown)" "bin/tui.sh" || exit 1
) || fail "the launcher preflight matrix failed on the re-provisioned fixture (byte-identical artifacts + unchanged config — investigate the fixture state)"

printf 'E2E REPROVISION: PASS — idempotent re-provision (%ss)\n' "$((SECONDS - START))"
