#!/usr/bin/env bash

set -uo pipefail

ROOT="${GROWTH_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"
SCANNER="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/scanners/src/graphscan.py"
LABEL="ready-for-agent"
MAX_NEW=2
new=0

log() { printf '%s\n' "growth-audit: $*" >&2; }

json="$(python3 "$SCANNER" --growth --json "$ROOT")"
rc=$?
if [ "$rc" -eq 0 ]; then
  log "no module grew — silent"
  exit 0
fi
if [ "$rc" -ne 1 ]; then
  log "the growth scan could not run: $json"
  exit 2
fi

modules="$(printf '%s' "$json" | python3 -c 'import json,sys; [print(f["module"], f["before"], f["now"]) for f in sorted(json.load(sys.stdin), key=lambda f: f["before"] - f["now"])]')"
while read -r module before now; do
  [ -n "$module" ] || continue
  title="fan-out growth: $module"
  body="The weekly growth audit flagged \`$module\`: Ce $before → $now over 30 days. Reduce its dependencies — remove one, reuse a facade it already depends on, or split the module. Close this when the fan-out has settled."
  existing="$(gh issue list --state open --search "\"$title\" in:title" --json number,title --jq "[.[] | select(.title == \"$title\")][0].number // empty")"
  if [ -n "$existing" ]; then
    gh issue comment "$existing" --body "Still growing: Ce $before → $now over the last 30 days."
    log "$module: updated #$existing"
  elif [ "$new" -lt "$MAX_NEW" ]; then
    new=$((new + 1))
    gh issue create --title "$title" --label "$LABEL" --body "$body"
    log "$module: filed"
  else
    log "$module: flagged, deferred to a later week (at most $MAX_NEW new issues per run)"
  fi
done <<< "$modules"
exit 0
