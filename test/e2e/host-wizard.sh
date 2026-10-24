#!/usr/bin/env bash
# host-wizard.sh — the #195 runbook as a wizard, per AGENTS.md: the E2E
# smoke's execution needs a real docker daemon (colima on the usual hosts),
# which is a HUMAN host step. This wizard walks those steps one prompt at a
# time, then runs the smoke and interprets the outcome. It never touches
# anything beyond reading host state and, on explicit y, starting colima.
#
#   bash test/e2e/host-wizard.sh
#
# Non-interactive (piped) invocations print the runbook as plain text instead
# of prompting, so pasting it into a ticket is equivalent to running it.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SMOKE="$HERE/smoke.sh"

EXPECTED_DURATION="first run 5-15 min (node base image pull + two image builds + npm installs); later runs faster with a warm docker cache"
EXPECTED_OUTPUT="E2E SMOKE: PASS — real provisioning + preflight + probes (<N>s)"

say()  { printf '%s\n' "$*"; }
step() { printf '\n== %s\n' "$*"; }
have() { command -v "$1" >/dev/null 2>&1; }

runbook() {
  say "E2E smoke runbook (#195) — docker-gated real-provisioning smoke"
  say ""
  say "  1. Prerequisite: a running docker daemon. On macOS the repo-standard"
  say "     path is colima:  brew install colima docker  (once), then start it:"
  say "         colima start --cpu 4 --memory 8"
  say "     (resources sized for two image builds; adjust to your machine)"
  say "  2. Verify:  docker info   (prints daemon details, no error)"
  say "  3. One command:"
  say "         bash test/e2e/smoke.sh"
  say "  4. Expected duration: $EXPECTED_DURATION"
  say "  5. Expected output:   $EXPECTED_OUTPUT"
  say "     Any other outcome prints an ERROR line naming the failed probe and"
  say "     the docker command to inspect it — paste that output back."
  say "  6. The smoke is networked by design (image pulls + npm); it is never"
  say "     part of push/PR CI. It cleans up after itself (images rmi'd,"
  say "     fixture + throwaway HOME removed)."
}

# Non-interactive: runbook only, no prompts, exit 0 (informational).
if [[ ! -t 0 ]]; then
  runbook
  exit 0
fi

ask() { # ask QUESTION -> answer in REPLY (default yes)
  REPLY=""
  read -r -p "$1 [Y/n] " REPLY </dev/tty 2>/dev/null || { runbook; exit 0; }
  [[ -z "$REPLY" || "$REPLY" = y || "$REPLY" = Y ]]
}

step "1. docker CLI"
if have docker; then
  say "found: $(command -v docker)"
else
  say "docker CLI not found. Install once, then re-run this wizard:"
  say "    brew install colima docker        # macOS"
  say "    sudo apt-get install docker.io    # Debian/Ubuntu (or use colima there too)"
  exit 1
fi

step "2. daemon (colima on the usual hosts)"
if docker info >/dev/null 2>&1; then
  say "daemon is up."
else
  say "docker is installed but its daemon is not reachable."
  if have colima; then
    if ask "start colima now? (colima start --cpu 4 --memory 8 — sized for two image builds)"; then
      colima start --cpu 4 --memory 8 || { say "colima start failed — fix the cause above, then re-run this wizard."; exit 1; }
    else
      say "start it yourself when ready:  colima start --cpu 4 --memory 8"
      exit 0
    fi
  else
    say "colima not found either. Install per step 1, then re-run this wizard."
    exit 1
  fi
fi

step "3. verify: docker info"
docker info >/dev/null || { say "docker info still failing — see its error above."; exit 1; }
say "daemon verified."

step "4. run the smoke"
say "one command:  bash test/e2e/smoke.sh"
say "expected duration: $EXPECTED_DURATION"
say "expected output:   $EXPECTED_OUTPUT"
if ask "run it now?"; then
  bash "$SMOKE"
  rc=$?
  say ""
  if [[ $rc -eq 0 ]]; then
    say "smoke exited 0. Two meanings, both fine:"
    say "  - it printed \"$EXPECTED_OUTPUT\"-shaped PASS line: the E2E flow is green;"
    say "  - it printed the named docker skip line: no daemon was reachable, nothing ran."
  else
    say "smoke FAILED (exit $rc) — the ERROR line names the failed step and the docker"
    say "command to inspect it. Paste the output (and the provision.log path it names)"
    say "back into the issue."
  fi
  exit $rc
fi
say "run it when ready:  bash test/e2e/smoke.sh"
exit 0
