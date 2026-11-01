#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

source bin/lib/herdrrelease.sh 2>/dev/null \
  || { echo "ERROR: bin/lib/herdrrelease.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)." >&2; exit 1; }

source bin/lib/tsname.sh 2>/dev/null \
  || { echo "ERROR: bin/lib/tsname.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)." >&2; exit 1; }

REBUILD=0; ATTACH=0; NAME_GIVEN=0; NAME_RAW=""; ARGS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --rebuild) REBUILD=1 ;;
    --attach) ATTACH=1 ;;
    --name)
      NAME_GIVEN=1
      if [[ $# -lt 2 || "$2" == --* ]]; then
        echo "ERROR: --name requires a value — pass the label as the next argument (e.g. --name work) or use --name=<label>." >&2; exit 1
      fi
      NAME_RAW="$2"; shift ;;
    --name=*) NAME_GIVEN=1; NAME_RAW="${1#--name=}" ;;  # #242: = form — same contract
    --) shift; ARGS+=("$@"); break ;;
    *) ARGS+=("$1") ;;
  esac; shift
done

if [[ $NAME_GIVEN -eq 1 ]]; then
  if [[ $ATTACH -eq 1 ]]; then
    echo "ERROR: --name cannot combine with --attach — the tailnet name is minted at container creation. Re-run without --name to attach to the live sandbox as-is, or without --attach to launch a fresh sandbox under the name." >&2
    exit 1
  fi
  TS_LABEL="$(tsname_sanitize "$NAME_RAW")" || {
    echo "ERROR: --name \"$NAME_RAW\" sanitizes to an empty tailnet label — pass 1-4 letters/digits (separators map to hyphens), e.g. work or orch." >&2
    exit 1
  }
  echo "==> Tailnet name label: $TS_LABEL (node joins as pi-tui-$TS_LABEL-<container id>)"
  export TUI_NAME="$TS_LABEL"
fi

have() { command -v "$1" >/dev/null 2>&1; }
have docker || { echo "ERROR: docker CLI not found — is colima installed? (brew install colima docker && colima start)" >&2; exit 1; }
docker info >/dev/null 2>&1 || { echo "ERROR: docker daemon unreachable — is colima running? (colima start)" >&2; exit 1; }

source bin/lib/nodedeps.sh \
  || { echo "ERROR: bin/lib/nodedeps.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)." >&2; exit 1; }
nd_require_host_platform node_modules "$(node -p 'process.platform + "-" + process.arch' 2>/dev/null || echo unknown)" "bin/tui.sh"

ENVF=.sandcastle/.env MODELS=.sandcastle/models.json
source bin/lib/envcheck.sh \
  || { echo "ERROR: bin/lib/envcheck.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)." >&2; exit 1; }
env_check_permissions "$ENVF"
env_require_provider_keys "$ENVF" GREENPT_API_KEY KAPITSA_API_KEY TENSORX_API_KEY
env_require_key "$ENVF" GH_TOKEN
env_require_launcher_keys "$ENVF" TAILSCALE_AUTHKEY
env_assert_key_agreement "$MODELS" GREENPT_API_KEY KAPITSA_API_KEY TENSORX_API_KEY


TUI=.sandcastle/tui.mts DF=.sandcastle/Dockerfile EPI=.sandcastle/entrypoint.sh MODELS=.sandcastle/models.json HASHF=.sandcastle/.image-build-hash
[[ -f $TUI ]] || { echo "ERROR: $TUI missing — run bin/init-repo.sh to provision." >&2; exit 1; }
[[ -f $DF && -f $EPI ]] || { echo "ERROR: interactive image inputs missing ($DF / $EPI) — run bin/init-repo.sh to provision." >&2; exit 1; }
[[ -f $MODELS ]] || { echo "ERROR: $MODELS missing — run bin/init-repo.sh to provision (it copies your host ~/.pi/agent/models.json into the repo)." >&2; exit 1; }
source bin/lib/imagebuild.sh \
  || { echo "ERROR: bin/lib/imagebuild.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)." >&2; exit 1; }
source bin/lib/pimirror.sh \
  || { echo "ERROR: bin/lib/pimirror.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)." >&2; exit 1; }
pimirror_stamp_ok "$DF" "$PIMIRROR_TPL_SHA_DOCKERFILE" \
  || { echo "ERROR: $DF was rendered from an older template — run bin/init-repo.sh to re-render, then relaunch." >&2; exit 1; }
PM_ST="$(pimirror_refresh "$DF" full)" || { echo "ERROR: pimirror_refresh failed on $DF (unexpected Dockerfile shape?) — run bin/init-repo.sh to re-render." >&2; exit 1; }
if [[ "$PM_ST" == changed ]]; then
  echo "==> Host pi versions drifted from $DF — re-pinned; image rebuilds this launch."
fi
# #157: list-MEMBERSHIP drift — the re-pin above re-versions only packages
# already in the rendered list; the list itself is repo-owned (NPM_EXTENSIONS
# in bin/init-repo.sh), so a host-side pi install/remove between provisions
# never reaches the image through the refresh. Diff the host settings.json
# against the rendered list and note the delta + the true remedy (edit the
# array, re-run the installer). A note, not a build trigger: no byte moves,
# ADR-0010's hash gate stays the single freshness decider. The AFK launcher
# skips this by design (ADR-0003: the AFK image bakes no extensions — no list
# to drift).
DRIFT_ST="$(pimirror_drift "$DF")" || { echo "ERROR: pimirror_drift failed on $DF (unexpected Dockerfile shape?) — run bin/init-repo.sh to re-render." >&2; exit 1; }
if [[ "$DRIFT_ST" == drift ]]; then
  echo "==> Package-list drift between your host and $DF — see the pimirror note above."
fi
IMG="$(image_tag_from_runner "$TUI")"
[[ -n $IMG ]] || { echo "ERROR: no sandbox imageName in $TUI — re-run bin/init-repo.sh (the launcher builds exactly the tag the runner uses)." >&2; exit 1; }
H_INPUTS=("$DF" "$EPI")
H="$(image_hash_compute "${H_INPUTS[@]}")"
PISTATE=.sandcastle/.pi-state
MANIFEST="$(pi_state_manifest "$DF")"
PI_DRIFTED=0
pi_state_fresh "$PISTATE" "$MANIFEST" || PI_DRIFTED=1

if [[ $REBUILD -eq 0 ]] && image_up_to_date "$IMG" "$HASHF" "$H" && pi_state_fresh "$PISTATE" "$MANIFEST"; then
  echo "==> Interactive image $IMG is up to date — skipping build. (Force: bin/tui.sh --rebuild)"
else
  FORCE="$REBUILD"
  if [[ "$PI_DRIFTED" -eq 1 ]]; then
    FORCE=1
    echo "==> Host pi state changed since the last build — forcing a cache-defeating rebuild so the sandbox re-floats pi + packages (#153):"
    pi_state_diff "$PISTATE" "$MANIFEST"
  fi
  echo "==> Building interactive image $IMG (dockerfile: $DF, context: .sandcastle/)…"
  image_build_maybe_forced "$IMG" "$FORCE"
  image_hash_write "$HASHF" "$H"
  pi_state_write "$PISTATE" "$MANIFEST"
  echo "==> wrote $HASHF + $PISTATE (next launch skips the build)."
fi

if [[ $ATTACH -eq 1 ]]; then
  export TUI_ATTACH=1
else
  unset TUI_ATTACH
fi

if [ -n "${HERDR_PANE_ID:-}" ] && [ "${HERDR_ENV:-}" = 1 ] && command -v herdr >/dev/null 2>&1; then
  run_with_herdr_release "$HERDR_PANE_ID" npx --yes tsx .sandcastle/tui.mts "${ARGS[@]+"${ARGS[@]}"}"
else
  exec npx --yes tsx .sandcastle/tui.mts "${ARGS[@]+"${ARGS[@]}"}"
fi
