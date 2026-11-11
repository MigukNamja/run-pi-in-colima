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
E2E_GATE_REFUSAL="ERROR: docker unavailable (CLI or daemon) — the gate requires the host full system test to RUN (RPI_E2E=1): a did-not-run outcome is a failure, never a skip (#543, ADR-0047). Bring docker up (colima) per test/e2e/host-wizard.sh, then re-run."

have() { command -v "$1" >/dev/null 2>&1; }

if ! have docker || ! docker info >/dev/null 2>&1; then
  if [[ "${RPI_E2E:-}" == "1" ]]; then
    printf '%s\n' "$E2E_GATE_REFUSAL" >&2
    exit 1
  fi
  printf '%s\n' "$E2E_SKIP_REASON"
  exit 0
fi

for tool in node npm npx git jq; do
  have "$tool" || { printf 'ERROR: %s not found — the E2E smoke provisions for real, so it needs the same tools as bin/init-repo.sh.\n' "$tool" >&2; exit 1; }
done

[[ -f "$INSTALLER" ]] || { printf 'ERROR: %s missing — run the smoke from a checkout of this repo.\n' "$INSTALLER" >&2; exit 1; }

START=$SECONDS
if [[ -n "${RPI_E2E_WORK_DIR:-}" && ( ! -d "$RPI_E2E_WORK_DIR" || ! -w "$RPI_E2E_WORK_DIR" ) ]]; then
  printf '%s\n' "ERROR: RPI_E2E_WORK_DIR=$RPI_E2E_WORK_DIR is not an existing, writable directory — create it first. It must be a path the docker daemon can bind-mount (colima's default share is your home dir)." >&2
  exit 1
fi
WORK="$(mktemp -d "${RPI_E2E_WORK_DIR:-$HOME}/e2e-smoke.XXXXXX")"
FIXTURE="$WORK/e2e-smoke"
SMOKE_HOME="$WORK/home"
IMG_TUI=""
IMG_AFK=""
cleanup_dump_err_tails() {
  local f
  for f in "$WORK"/*.err; do
    [[ -f "$f" ]] || continue
    printf '[e2e] ---- captured %s (tail) ----\n' "${f##*/}" >&2
    tail -n 15 "$f" >&2
  done
}

cleanup_rmi_leftovers() {
  # tag from a crashed run would be silently REUSED by docker, not rebuilt —
  # the freshness check keys on the hash file inside the fixture, which dies
  # with it, so a leftover image must not survive the run).
  [[ -n "$IMG_TUI" ]] && docker rmi -f "$IMG_TUI" >/dev/null 2>&1 || true
  [[ -n "$IMG_AFK" ]] && docker rmi -f "$IMG_AFK" >/dev/null 2>&1 || true
}

cleanup_workdir() {
  if [[ -n "${WORK:-}" && -d "$WORK" && "$WORK" == */e2e-smoke.* ]]; then
    rm -rf "$WORK"
  fi
}

cleanup() {
  local rc=$?
  if [[ "$rc" -ne 0 ]]; then
    cleanup_dump_err_tails
  fi
  cleanup_rmi_leftovers
  cleanup_workdir
  exit $rc
}
trap cleanup EXIT INT TERM

step() { printf '[e2e] %s\n' "$*"; }
fail() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

step "1/6 fixture + throwaway HOME (fake pi provider config, generated key material)"
mkdir -p "$FIXTURE" "$SMOKE_HOME/.pi/agent"
git -C "$FIXTURE" init -q -b main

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
git config --file "$SMOKE_HOME/.gitconfig" user.email e2e-smoke@example.invalid
git config --file "$SMOKE_HOME/.gitconfig" user.name "E2E Smoke"

E2E_KEY="$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
E2E_TOKEN="$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
mkdir -p "$FIXTURE/.sandcastle"
umask 077
printf 'GREENPT_API_KEY=%s\nGH_TOKEN=%s\n' "$E2E_KEY" "$E2E_TOKEN" > "$FIXTURE/.sandcastle/.env"
umask 022

step "2/6 bin/init-repo.sh full provisioning (both image builds — minutes on first run)"
REAL_DOCKER_CONFIG="${DOCKER_CONFIG:-$HOME/.docker}"
PROVISION_LOG="$WORK/provision.log"
if ! DOCKER_CONFIG="$REAL_DOCKER_CONFIG" HOME="$SMOKE_HOME" bash "$INSTALLER" "$FIXTURE" >"$PROVISION_LOG" 2>&1; then
  tail -n 40 "$PROVISION_LOG" >&2 || true
  fail "provisioning failed — full log: $PROVISION_LOG"
fi

EXT_LINE="$(grep -o 'extensions verified in image .*' "$PROVISION_LOG" | tail -n 1 || true)"
[[ -n "$EXT_LINE" ]] || fail "provision.log has no 'extensions verified in image (...)' line — the in-image extension probe never reported; provisioning success is not proof the probe counted the provisioned set, the count line is the only direct signal. Full log: $PROVISION_LOG"
case "$EXT_LINE" in
  *"4 repo-owned extensions + 0 loose items,"*) ;;
  *) fail "the verified count is not '4 repo-owned extensions + 0 loose items' ('$EXT_LINE') — the four repo-owned extensions (herdr fork, skill-tool shim, prompt-history.ts, subagent/) are provisioned from the installer checkout and probed in-image (#374), so a smaller count means the provision-to-probe chain (provision helpers, Dockerfile COPY, presence filter) dropped an item and the probe passed vacuously (#323's window); LOOSE_EXTENSIONS is empty in production (#374), so any loose count above 0 means a seeded host leaked in." ;;
esac
step "    $EXT_LINE"

for artifact in bin/tui.sh bin/afk.sh .sandcastle/Dockerfile .sandcastle/Dockerfile.afk \
  .sandcastle/main.mts .sandcastle/tui.mts .sandcastle/entrypoint.sh .sandcastle/models.json \
  .sandcastle/afklock.mjs .sandcastle/afksync.mjs \
  .sandcastle/SETUP_ISSUE_TRACKER.md package.json; do
  [[ -f "$FIXTURE/$artifact" ]] || fail "provisioning artifact missing: $artifact"
done
[[ -f "$FIXTURE/.sandcastle/.env" ]] || fail ".env missing after provisioning (a pre-existing .env is the user's file — the installer must leave it byte-untouched, #357)"
[[ ! -f "$FIXTURE/.sandcastle/.env.example" ]] || fail ".sandcastle/.env.example exists after provisioning — the installer must never write a credential file (#357: deleted outright; the credential-proxy store is the one source)"
grep -q 'no credential-proxy store at' "$PROVISION_LOG" \
  || fail "the installer's key gate did not report the store-absent posture — provisioning must warn-and-continue without a store (#357: fail-open provision), not silently skip the gate"
step "    artifacts present (launchers, both Dockerfiles, runner files, staged models.json); key gate warned store-absent and provisioning continued; no .env.example written"

step "3/6 store-absent launcher refusal (fail-closed launch, #357): the preflight must refuse and name bin/bootstrap-store.sh"
(
  cd "$FIXTURE" || exit 1
  unset DOCKER_HOST DOCKER_CONTEXT
  export RPI_PROXY_STORE_DIR="$WORK/store-absent-probe"
  # shellcheck disable=SC1091
  source bin/lib/launcherlib.sh || exit 1
  if ( launcher_preflight ) >/dev/null 2>"$WORK/storeabsent.err"; then
    printf 'ERROR: launcher_preflight passed with no credential-proxy store — launching must refuse until the store is live (ADR-0020/#357)\n' >&2
    exit 1
  fi
  grep -q 'bin/bootstrap-store.sh' "$WORK/storeabsent.err" || { printf 'ERROR: the store-absent refusal does not name bin/bootstrap-store.sh (the fresh-host remedy)\n' >&2; exit 1; }
  grep -q 'bin/migrate-proxy-stage1.sh' "$WORK/storeabsent.err" || { printf 'ERROR: the store-absent refusal does not name bin/migrate-proxy-stage1.sh (the legacy-.env remedy)\n' >&2; exit 1; }
  nd_require_host_platform node_modules \
    "$(node -p 'process.platform + "-" + process.arch' 2>/dev/null || echo unknown)" "bin/tui.sh" || exit 1
) || fail "store-absent launcher refusal probe failed (its ERROR lines name the contract: launching refuses without the store and names both remedies)"
step "    store-absent preflight refuses, naming bin/bootstrap-store.sh + bin/migrate-proxy-stage1.sh; node_modules platform check passes; the probe pins RPI_PROXY_STORE_DIR at an absent path under the work dir (a proxy-mode host's live store must not leak into the store-absent posture) with HOME left real so docker's colima context still resolves"

step "3b/6 proxy-mode matrix (#334/#357): migrate the fixture to the credential-proxy store, then refusal + ambient-net probes"
(
  cd "$FIXTURE" || exit 1
  STORE="$WORK/store"
  export RPI_PROXY_STORE_DIR="$STORE"
  cp "$ROOT/bin/migrate-proxy-stage1.sh" bin/migrate-proxy-stage1.sh || exit 1
  bash bin/migrate-proxy-stage1.sh || exit 1
  rm -f bin/migrate-proxy-stage1.sh
  umask 077
  printf 'GH_TOKEN=%s\n' "$E2E_TOKEN" > "$STORE/forwards.env"
  chmod 600 "$STORE/forwards.env"
  umask 022
  umask 077
  sed 's/^GH_TOKEN=.*/GH_TOKEN=/' "$FIXTURE/.sandcastle/.env" > "$WORK/.env.dekey" || { printf 'ERROR: the stage-2 de-key sed failed on the fixture .env\n' >&2; exit 1; }
  mv "$WORK/.env.dekey" "$FIXTURE/.sandcastle/.env"
  chmod 600 "$FIXTURE/.sandcastle/.env"
  umask 022
  grep -q '^GH_TOKEN=$' "$FIXTURE/.sandcastle/.env" || { printf 'ERROR: the stage-2 de-key did not leave the name-only GH_TOKEN= marker in the fixture .env\n' >&2; exit 1; }
  source bin/lib/launcherlib.sh || exit 1
  launcher_preflight || exit 1
) || fail "#334 proxy-mode preflight failed on the migrated fixture (its ERROR lines name the violated gate)"
step "    migrated fixture: store check + stage-2 de-key (.env names-only, value only in forwards.env) + GH_TOKEN forward all pass in proxy mode"
(
  cd "$FIXTURE" || exit 1
  export RPI_PROXY_STORE_DIR="$WORK/store"
  source bin/lib/launcherlib.sh || exit 1
  cp .sandcastle/.env "$WORK/.env.clean"
  printf 'GREENPT_API_KEY=\n' >> .sandcastle/.env
  if ( launcher_preflight ) >/dev/null 2>"$WORK/refusal.err"; then
    printf 'ERROR: re-adding an empty GREENPT_API_KEY= line did not refuse the launch — the #334 ambient channel is open through the runner env fallback\n' >&2
    exit 1
  fi
  grep -q "GREENPT_API_KEY" "$WORK/refusal.err" || { printf 'ERROR: refusal does not name the offending key\n' >&2; exit 1; }
  grep -q '^GREENPT_API_KEY=$' .sandcastle/.env || { printf 'ERROR: the refusal path edited .env in place — the gate must refuse, never repair\n' >&2; exit 1; }
  umask 077
  grep -v '^GREENPT_API_KEY=$' .sandcastle/.env > "$WORK/.env.undo" || { printf 'ERROR: could not recompute .env without the appended line\n' >&2; exit 1; }
  mv "$WORK/.env.undo" .sandcastle/.env
  umask 022
  cmp -s .sandcastle/.env "$WORK/.env.clean" || { printf 'ERROR: the refusal probe left its empty-line edit in .env — restore failed (the 5/6 re-provision would snapshot the polluted file)\n' >&2; exit 1; }
) || fail "#334 refusal probe failed (its ERROR lines name the contract: an empty re-added provider line must refuse, and .env must be restored)"
step "    refusal probe: empty re-added provider line refuses the launch; .env restored byte-identical"
(
  cd "$FIXTURE" || exit 1
  export RPI_PROXY_STORE_DIR="$WORK/store"
  source bin/lib/launcherlib.sh || exit 1
  cp "$WORK/store/forwards.env" "$WORK/forwards.clean"
  umask 077
  printf 'GREENPT_API_KEY=e2e-poison-DO-NOT-SHIP\n' >> "$WORK/store/forwards.env"
  chmod 600 "$WORK/store/forwards.env"
  umask 022
  if ( launcher_preflight ) >/dev/null 2>"$WORK/fwd-refusal.err"; then
    printf 'ERROR: a provider key in forwards.env did not refuse the launch — the #343 forward channel is open at the preflight\n' >&2
    exit 1
  fi
  grep -q "GREENPT_API_KEY" "$WORK/fwd-refusal.err" || { printf 'ERROR: the forwards refusal does not name the offending key\n' >&2; exit 1; }
  grep -q 'forwards.env' "$WORK/fwd-refusal.err" || { printf 'ERROR: the forwards refusal does not name the offending file\n' >&2; exit 1; }
  FWD_KEYS="$(FIXTURE_FORWARDS="$FIXTURE/.sandcastle/forwards.mjs" RPI_PROXY_STORE_DIR="$WORK/store" node --input-type=module -e 'const { loadForwards } = await import(process.env.FIXTURE_FORWARDS); process.stdout.write(Object.keys(loadForwards()).sort().join(",") + "\n");')" \
    || { printf 'ERROR: the runner-side #343 probe could not load the provisioned forwards.mjs\n' >&2; exit 1; }
  [[ "$FWD_KEYS" == "GH_TOKEN" ]] || { printf 'ERROR: the provisioned forwards.mjs forwarded [%s] from a poisoned forwards.env — the allowlist did not drop the provider key (expected exactly GH_TOKEN)\n' "$FWD_KEYS" >&2; exit 1; }
  umask 077
  cp "$WORK/forwards.clean" "$WORK/store/forwards.env"
  chmod 600 "$WORK/store/forwards.env"
  umask 022
  cmp -s "$WORK/store/forwards.env" "$WORK/forwards.clean" || { printf 'ERROR: the #343 probe left its poison line in forwards.env — restore failed\n' >&2; exit 1; }
) || fail "#343 forwards probe failed (its ERROR lines name the contract: a provider key in forwards.env refuses the preflight AND the provisioned runner's forward map drops it)"
step "    forwards probe: poisoned forwards.env refuses the preflight and the provisioned forwards.mjs drops the key (map = GH_TOKEN only); forwards.env restored byte-identical"
(
  cd "$FIXTURE" || exit 1
  export RPI_PROXY_STORE_DIR="$WORK/store"
  source bin/lib/launcherlib.sh || exit 1
  cp .sandcastle/.env "$WORK/.env.clean"
  cp "$WORK/store/forwards.env" "$WORK/forwards.clean"
  umask 077
  printf 'ZZPROBE_CANARY=\n' >> .sandcastle/.env
  printf 'ZZPROBE_CANARY=e2e-poison-DO-NOT-SHIP\n' >> "$WORK/store/forwards.env"
  chmod 600 .sandcastle/.env "$WORK/store/forwards.env"
  umask 022
  if ( launcher_preflight ) >/dev/null 2>"$WORK/fwd-vocab-refusal.err"; then
    printf 'ERROR: a name-only line supplied off the forwardable vocabulary did not refuse the launch — the #347 pass-then-discard hole is open at the preflight (the runner would drop the forward and the name would resolve to an ambient value)\n' >&2
    exit 1
  fi
  grep -q "ZZPROBE_CANARY" "$WORK/fwd-vocab-refusal.err" || { printf 'ERROR: the supply refusal does not name the offending name\n' >&2; exit 1; }
  grep -q 'forwards.env' "$WORK/fwd-vocab-refusal.err" || { printf 'ERROR: the supply refusal does not name the offending file\n' >&2; exit 1; }
  grep -q "FORWARDABLE_NAMES" "$WORK/fwd-vocab-refusal.err" || { printf 'ERROR: the supply refusal does not name the deliberate-vocabulary remedy\n' >&2; exit 1; }
  grep -q "GH_TOKEN" "$WORK/fwd-vocab-refusal.err" || { printf 'ERROR: the supply refusal does not list the current vocabulary — the positive control proving GH_TOKEN itself is still forwardable\n' >&2; exit 1; }
  umask 077
  grep -v '^ZZPROBE_CANARY=' .sandcastle/.env > "$WORK/.env.undo" || { printf 'ERROR: could not recompute .env without the canary line\n' >&2; exit 1; }
  mv "$WORK/.env.undo" .sandcastle/.env
  grep -v '^ZZPROBE_CANARY=' "$WORK/store/forwards.env" > "$WORK/forwards.undo" || { printf 'ERROR: could not recompute forwards.env without the canary line\n' >&2; exit 1; }
  mv "$WORK/forwards.undo" "$WORK/store/forwards.env"
  chmod 600 .sandcastle/.env "$WORK/store/forwards.env"
  umask 022
  cmp -s .sandcastle/.env "$WORK/.env.clean" || { printf 'ERROR: the #347 probe left its canary line in .env — restore failed (the 5/6 re-provision would snapshot the polluted file)\n' >&2; exit 1; }
  cmp -s "$WORK/store/forwards.env" "$WORK/forwards.clean" || { printf 'ERROR: the #347 probe left its canary line in forwards.env — restore failed\n' >&2; exit 1; }
  launcher_preflight || exit 1
) || fail "#347 supply probe failed (its ERROR lines name the contract: a name-only line supplied off the forwardable vocabulary refuses the preflight; the refusal must name FORWARDABLE_NAMES and list the vocabulary with GH_TOKEN in it)"
step "    #347 supply probe: name-only .env line + off-vocabulary forwards value refuses pre-launch, remedy names FORWARDABLE_NAMES and the vocabulary (GH_TOKEN visible); files restored byte-identical, preflight passes again (names-only manifest — the store's forwards.env is the one source, stage 2)"
( cd "$FIXTURE" && source bin/lib/imagebuild.sh && image_tag_from_runner .sandcastle/tui.mts ) > "$WORK/img_tui_334" || fail "cannot parse the interactive image tag for the #334 ambient-net probe"
IMG_TUI_334="$(tr -d '[:space:]' < "$WORK/img_tui_334")"
[[ -n "$IMG_TUI_334" ]] || fail "empty interactive image tag for the #334 ambient-net probe"
UID_GID="$(id -u):$(id -g)"
mkdir -p "$WORK/fakebin"
printf '#!/bin/sh\nenv\n' > "$WORK/fakebin/pi"
chmod 755 "$WORK/fakebin/pi"
umask 077
printf 'GREENPT_API_KEY=\nAMBIENTPROBE_SENTINEL=\n' > "$WORK/probe.env"
chmod 600 "$WORK/probe.env"
umask 022
printf '[e2e]     ambient-net probe hand-builds the runner -e injection (resolveEnv approximation: file keys with ambient fallback; resolveEnv is unexported)\n'
[[ -f "$FIXTURE/.sandcastle/.env" ]] || fail "#334 ambient-net probe: the fixture lost .sandcastle/.env before the probe (restoration failed) — this is a fixture bug, not a docker problem"
docker run --rm --entrypoint sh --user "$UID_GID" -v "$FIXTURE:/home/agent/workspace" "$IMG_TUI_334" -c 'test -f /home/agent/workspace/.sandcastle/.env' 2>"$WORK/vis.err" \
  || fail "#334 ambient-net probe: the daemon mounted an empty or divergent workspace — colima does not share $FIXTURE with the VM (its default share is your home dir; the file exists on your host). Re-run with RPI_E2E_WORK_DIR set to a daemon-visible directory, or add this path to colima's mounts (colima start --mount …). Daemon said: $(cat "$WORK/vis.err")"
docker run --rm --entrypoint /usr/local/bin/pi-work --user "$UID_GID" -e HOME=/home/agent -e TMUX=probe \
  -e PATH=/tmp/fakebin:/usr/local/bin:/usr/bin:/bin \
  -e GREENPT_API_KEY=ambient-sentinel -e AMBIENTPROBE_SENTINEL=here \
  -v "$WORK/fakebin:/tmp/fakebin:ro" \
  -v "$FIXTURE:/home/agent/workspace" \
  -v "$WORK/probe.env:/home/agent/workspace/.sandcastle/.env:ro" \
  "$IMG_TUI_334" > "$WORK/ambient.out" 2>"$WORK/ambient.err" \
  || fail "#334 ambient-net probe: pi-work run failed: $(cat "$WORK/ambient.err")"
grep -q '^AMBIENTPROBE_SENTINEL=here$' "$WORK/ambient.out" \
  || fail "#334 ambient-net probe: positive control absent — the harness cannot demonstrate the ambient fill (probe invalid, not a pass)"
if grep -q 'ambient-sentinel' "$WORK/ambient.out"; then
  fail "#334 ambient-net probe: provider key leaked from the ambient env through the baked pi-work (the conditional unset did not fire)"
fi
step "    ambient-net: baked pi-work unsets the re-added provider name; sentinel control survives"

step "4/6 entrypoint probes (interactive + AFK images, runtime UID, no secrets mounted)"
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
probe() {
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
probe "$IMG_AFK" 'printf "protocol=https\nhost=github.com\n\n" | GH_TOKEN=e2e-probe git credential fill | grep -q "password=e2e-probe"' \
  "AFK ($IMG_AFK): credential helper answers github.com from GH_TOKEN"
probe "$IMG_AFK" 'printf "protocol=https\nhost=example.com\n\n" | GH_TOKEN=e2e-probe git credential fill | grep -q . && exit 1 || exit 0' \
  "AFK ($IMG_AFK): credential helper stays silent for non-github hosts"
step "    probes pass on $IMG_TUI and $IMG_AFK"

step "5/6 re-provision scenario (the installer re-runs over the same fixture — the idempotency byte-contract)"
E2E_FIXTURE="$FIXTURE" E2E_HOME="$SMOKE_HOME" E2E_IMG_TUI="$IMG_TUI" E2E_IMG_AFK="$IMG_AFK" E2E_PROXY_STORE_DIR="$WORK/store" \
  bash "$ROOT/test/e2e/reprovision.sh" || fail "re-provision scenario failed — its ERROR lines name the violated contract"

step "6/6 cleanup (images rmi'd, fixture + throwaway HOME removed)"
printf 'E2E SMOKE: PASS — real provisioning + preflight + probes (%ss)\n' "$((SECONDS - START))"
