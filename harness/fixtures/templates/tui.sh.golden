#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

source bin/lib/verdicts.sh 2>/dev/null \
  || { echo "ERROR: bin/lib/verdicts.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)." >&2; exit 1; }

source bin/lib/herdrrelease.sh 2>/dev/null \
  || { echo "ERROR: bin/lib/herdrrelease.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)." >&2; exit 1; }

source bin/lib/launcherlib.sh 2>/dev/null \
  || { echo "ERROR: bin/lib/launcherlib.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)." >&2; exit 1; }

launcher_parse_args "attach sep probe" "$@"

if [[ $NAME_GIVEN -eq 1 ]]; then
  { printf '%s\n' "ERROR: --name is no longer supported — the sandbox has no tailnet node; drop the flag and re-run." >&2; exit 1; }
fi

mac_tailnet_state() {
  local ts_bin tmp backend pid seq_wake waitrc=0
  ts_bin="$(command -v tailscale 2>/dev/null || printf '%s' '/Applications/Tailscale.app/Contents/MacOS/Tailscale')"
  if [[ ! -x "$ts_bin" ]]; then
    printf '%s\n' "==> Mac tailnet state: cannot tell (no tailscale CLI found)"
    return 0
  fi
  tmp="$(mktemp "${TMPDIR:-/tmp}/tui-tailnet-state.XXXXXX")"
  "$ts_bin" status --json >"$tmp" 2>/dev/null &
  pid=$!
  for seq_wake in 1 2 3 4 5 6; do
    kill -0 "$pid" 2>/dev/null || break
    sleep 0.5
  done
  if kill -0 "$pid" 2>/dev/null; then
    kill "$pid" 2>/dev/null \
      || printf '%s\n' "WARNING: the tailscale status call ($pid) did not take the stop signal — the TUI continues without the tailnet state." >&2
    wait "$pid" 2>/dev/null || waitrc=$?
    [[ $waitrc -eq 0 ]] \
      || printf '%s\n' "WARNING: the tailscale status call ($pid) ended on status $waitrc instead of a clean exit — its output is discarded." >&2
    rm -f "$tmp"
    printf '%s\n' "==> Mac tailnet state: cannot tell (status call did not return within 3s)"
    return 0
  fi
  backend="$(sed -n 's/.*"BackendState"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$tmp" | head -n 1)"
  rm -f "$tmp"
  if [[ -z "$backend" ]]; then
    printf '%s\n' "==> Mac tailnet state: cannot tell (no status output)"
  elif [[ "$backend" == "Running" ]]; then
    printf '%s\n' "==> Mac tailnet state: on the tailnet"
  else
    printf '%s\n' "==> Mac tailnet state: off the tailnet ($backend)"
    printf '%s\n' "WARNING: the Mac is off the tailnet — tailnet-only model upstreams (resolveTo-pinned) are unreachable from the proxy; the launch continues." >&2
  fi
  return 0
}

if [[ $PROBE -eq 1 ]]; then
  if [[ ${#ARGS[@]} -eq 0 && $NAME_GIVEN -eq 0 && $ATTACH -eq 0 ]]; then
    launcher_preflight
    mac_tailnet_state
    printf '%s\n' "TUI preflight: OK"
    exit 0
  fi
  { printf '%s\n' "ERROR: the preflight probe combines with nothing — re-run ./bin/tui.sh --preflight alone; --attach belongs to a real launch." >&2; exit 1; }
fi

launcher_preflight
mac_tailnet_state

source bin/lib/advisorstage.sh 2>/dev/null \
  || { echo "ERROR: bin/lib/advisorstage.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)." >&2; exit 1; }
info() { printf '%s\n' "==> $*"; }
warn() { printf '%s\n' "WARNING: $*" >&2; }
advisorstage_promote || warn "advisor config promotion failed — the launch continues with the config already staged."

source bin/lib/gitleakspin.sh 2>/dev/null \
  || warn "bin/lib/gitleakspin.sh could not be sourced — this launch runs without the gitleaks notice."
if command -v gitleakspin_notice >/dev/null 2>&1; then
  gitleakspin_notice
  ( gitleakspin_refresh ) </dev/null >/dev/null 2>&1 &
fi

source bin/lib/zanitynotice.sh 2>/dev/null \
  || warn "bin/lib/zanitynotice.sh could not be sourced — this launch runs without the zanity notice."
if command -v zanitynotice >/dev/null 2>&1; then
  zanitynotice
  ( ZANITY_PIN_ALLOW_FETCH=1 zanitynotice_refresh ) </dev/null >/dev/null 2>&1 &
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
