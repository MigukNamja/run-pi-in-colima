#!/usr/bin/env bash
set -uo pipefail
here="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$here" || exit 2
mkdir -p tmp
log=tmp/698-acceptance.log
: > "$log"

say() { printf '%s\n' "$*" | tee -a "$log"; }

say "== #698 acceptance — a real container must refuse every write to the human-only image path set"
say "repo   $(git rev-parse --short HEAD) $(git rev-parse --abbrev-ref HEAD) · $(uname -s) $(uname -m) · $(date -u +%Y-%m-%dT%H:%M:%SZ)"
say "docker $(command -v docker || printf 'absent') · daemon $(docker info --format '{{.ServerVersion}}' 2>/dev/null || printf 'unreachable') · image ${AFK_ACCEPTANCE_IMAGE:-<AFK_ACCEPTANCE_IMAGE unset>}"

if ! command -v docker >/dev/null 2>&1; then
  say "RESULT: CANNOT RUN — no docker CLI on this host. Run this on the Mac with colima up:"
  say "  AFK_ACCEPTANCE_IMAGE=<an image with node+git> bash afk-run/test/humanonlymounts-docker.acceptance.sh"
  exit 3
fi
if ! docker info >/dev/null 2>&1; then
  say "RESULT: CANNOT RUN — the docker CLI is here but the daemon is not (start colima, then rerun)."
  exit 3
fi
if [ -z "${AFK_ACCEPTANCE_IMAGE:-}" ]; then
  say "RESULT: CANNOT RUN — AFK_ACCEPTANCE_IMAGE names the image the sandbox runs in. Images present here:"
  docker images --format '  {{.Repository}}:{{.Tag}} ({{.ID}})' 2>/dev/null | head -20 | tee -a "$log"
  exit 3
fi

node --test --test-reporter=tap afk-run/test/humanonlymounts-docker.acceptance.mjs >> "$log" 2>&1
rc=$?

if grep -q '# SKIP' "$log"; then
  say "RESULT: CANNOT RUN — the acceptance skipped; the named reason is in the log:"
  grep '# SKIP' "$log" | sed 's/^/  /' | tee -a "$log"
  exit 3
fi
if [ "$rc" -ne 0 ] || grep -qE '^not ok' "$log"; then
  say "RESULT: FAIL — the acceptance ran and refused to pass; the failing assertion is in $log"
  grep -E '^(not ok|  error:|  #|    \+|    -)' "$log" | head -40 | sed 's/^/  /' | tee -a "$log"
  exit 1
fi
if ! grep -q 'environment: head .* image ' "$log"; then
  say "RESULT: FAIL — the acceptance printed no environment line (head, image, platform); its PASS cannot be attributed to a revision."
  exit 1
fi
say "RESULT: PASS — every declared mutation was refused by the read-only bind, the control write outside the set succeeded,"
say "         the worktree stayed at $(git rev-parse --short HEAD) with no landed commit, and the refusal classified as a blocked ticket."
say "log    $here/$log"
exit 0
