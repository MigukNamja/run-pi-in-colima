#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

source bin/lib/herdrrelease.sh 2>/dev/null \
  || { echo "ERROR: bin/lib/herdrrelease.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)." >&2; exit 1; }

source bin/lib/launcherlib.sh 2>/dev/null \
  || { echo "ERROR: bin/lib/launcherlib.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)." >&2; exit 1; }

launcher_parse_args "attach sep probe" "$@"

if [[ $PROBE -eq 1 ]]; then
  if [[ ${#ARGS[@]} -eq 0 && $NAME_GIVEN -eq 0 && $ATTACH -eq 0 ]]; then
    launcher_stage_name join
    launcher_preflight
    env_require_launch_credential "$ENVF" TAILSCALE_AUTHKEY
    printf '%s\n' "TUI preflight: OK"
    exit 0
  fi
  { printf '%s\n' "ERROR: the preflight probe combines with nothing — re-run ./bin/tui.sh --preflight alone; --name and --attach belong to a real launch." >&2; exit 1; }
fi

launcher_stage_name join

launcher_preflight
env_require_launch_credential "$ENVF" TAILSCALE_AUTHKEY

source bin/lib/advisorstage.sh 2>/dev/null \
  || { echo "ERROR: bin/lib/advisorstage.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)." >&2; exit 1; }
info() { printf '%s\n' "==> $*"; }
warn() { printf '%s\n' "WARNING: $*" >&2; }
advisorstage_promote || warn "advisor config promotion failed — the launch continues with the config already staged."

source bin/lib/gitleakspin.sh 2>/dev/null || true
if command -v gitleakspin_notice >/dev/null 2>&1; then
  gitleakspin_notice
  ( gitleakspin_refresh ) </dev/null >/dev/null 2>&1 &
fi

TUI=.sandcastle/tui.mts DF=.sandcastle/Dockerfile
# #157: list-MEMBERSHIP drift — the re-pin above re-versions only packages
# already in the rendered list; the list itself is repo-owned (NPM_EXTENSIONS
# in bin/init-repo.sh), so a host-side pi install/remove between provisions
# never reaches the image through the refresh. Diff the host settings.json
# against the rendered list and note the delta + the true remedy (edit the
# array, re-run the installer). A note, not a build trigger: no byte moves,
# The hash gate stays the single freshness decider. The AFK launcher
# skips this by design (the AFK image bakes no extensions — no list
# to drift).
DRIFT_ST="$(pimirror_drift "$DF")" || { echo "ERROR: pimirror_drift failed on $DF (unexpected Dockerfile shape?) — run bin/init-repo.sh to re-render." >&2; exit 1; }
if [[ "$DRIFT_ST" == drift ]]; then
  echo "==> Package-list drift between your host and $DF — see the pimirror note above."
fi

launcher_ensure_image "$TUI" "$DF" tui

if [[ $ATTACH -eq 1 ]]; then
  export TUI_ATTACH=1
else
  unset TUI_ATTACH
fi

if [ -n "${HERDR_PANE_ID:-}" ] && [ "${HERDR_ENV:-}" = 1 ] && command -v herdr >/dev/null 2>&1; then
  PATH="$PWD/bin/lib/gitshim:$PATH" run_with_herdr_release "$HERDR_PANE_ID" npx --yes tsx .sandcastle/tui.mts "${ARGS[@]+"${ARGS[@]}"}"
else
  PATH="$PWD/bin/lib/gitshim:$PATH" exec npx --yes tsx .sandcastle/tui.mts "${ARGS[@]+"${ARGS[@]}"}"
fi
