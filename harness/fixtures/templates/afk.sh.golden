#!/usr/bin/env bash
# afk.sh — one command to kick off an AFK (headless) sandcastle run.
#
#   ./bin/afk.sh            build the image if needed, then run the queue
#   ./bin/afk.sh --rebuild  force a TRUE rebuild: defeats the layer cache,
#                           ID-verified (#153)
#   npm run afk             alias for ./bin/afk.sh
#
# Environment variables:
#   AFK_MODEL                <provider>/<model-id>:<thinking>; --model wins
#   AFK_MAX_TICKETS          ticket sessions per invocation (0 = unlimited)
#   AFK_MAX_MINUTES          run deadline in minutes (0 = disabled)
#   AFK_HUMAN_ONLY           1 applies the human-only path rules, 0 does not
#   AFK_SESSION_RETRIES      retries of a failed ticket session
#   AFK_RETRY_BACKOFF_MS     wait between session retries, in ms
#   AFK_EPILOGUE_DRY         1 makes the end-of-run epilogue a dry run
#   AFKLOG_TITLEMAP_TIMEOUT  seconds bound on the gh issue-title lookup
#   AFK_DOCTOR_TTL_SECONDS   seconds an afk-doctor OK stays cached
#   AFK_DOCTOR_PROBE_TIMEOUT seconds bound on afk-doctor's preflight probe
set -euo pipefail

G=$'\033[32m'; Y=$'\033[33m'; R=$'\033[31m'; O=$'\033[0m'
info() { printf '%s\n' "${G}==>${O} $*"; }
warn() { printf '%s\n' "${Y}WARNING:${O} $*" >&2; }

cd "$(dirname "${BASH_SOURCE[0]}")/.."

source bin/lib/verdicts.sh 2>/dev/null \
  || { printf '%s\n' "${R}ERROR:${O} bin/lib/verdicts.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)." >&2; exit 1; }

source bin/lib/launcherlib.sh 2>/dev/null \
  || die "bin/lib/launcherlib.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)."

launcher_parse_args "help probe model" "$@"

if [[ $NAME_GIVEN -eq 1 ]]; then
  die "--name is no longer supported — the sandbox has no tailnet node; drop the flag and re-run"
fi

if [[ $PROBE -eq 1 ]]; then
  if [[ ${#ARGS[@]} -eq 0 && $NAME_GIVEN -eq 0 && $REBUILD -eq 0 ]]; then
    launcher_preflight
    printf '%s\n' "AFK preflight: OK"
    exit 0
  fi
  die "the preflight probe combines with nothing — re-run ./bin/afk.sh --preflight alone; --rebuild belongs to a real launch."
fi

launcher_preflight
[[ ! -f .sandcastle/humanonlymounts.mjs ]] || node .sandcastle/humanonlymounts.mjs --check-review-chain . || die "the AFK run needs the code-review chain (skill tool, code-review skill, subagent extension, reviewer agent) — the error above names the missing piece; run bin/init-repo.sh to provision the shipped parts, then relaunch."
grep -q '^# Task' .sandcastle/prompt.md 2>/dev/null \
  || warn ".sandcastle/prompt.md has no '# Task' section (blank template?) — the run would start with an empty task."

source bin/lib/advisorstage.sh 2>/dev/null \
  || die "bin/lib/advisorstage.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)."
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

MAIN=.sandcastle/main.mts DF=.sandcastle/Dockerfile.afk
[[ -f .sandcastle/afklock.mjs && -f .sandcastle/afksync.mjs ]] || die "AFK runtime modules missing (.sandcastle/afklock.mjs / .sandcastle/afksync.mjs) — run bin/init-repo.sh to provision."

launcher_ensure_image "$MAIN" "$DF" afk

source bin/lib/afksync.sh \
  || die "bin/lib/afksync.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)."
source bin/lib/afkreport.sh \
  || die "bin/lib/afkreport.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)."
source bin/lib/afklogrotate.sh \
  || die "bin/lib/afklogrotate.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)."
source bin/lib/afkrunlog.sh \
  || die "bin/lib/afkrunlog.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)."
afksync_preflight
afkreport_pin_base
export AFKREPORT_BASE
AFKLOG=.sandcastle/logs/afk.log
AFKLOG_AWK=bin/lib/afklog.awk
[[ -f $AFKLOG_AWK ]] || die "bin/lib/afklog.awk missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)."
AFKLOG_TITLEMAP=.sandcastle/logs/titles.tsv
afklog_fetch_titles() {
  rm -f "$1"
  command -v gh >/dev/null 2>&1 || return 0
  local rc=0
  bounded_run "$1" "${AFKLOG_TITLEMAP_TIMEOUT:-10}" \
    gh issue list --state open --label ready-for-agent --limit 100 --json number,title \
    --jq '.[] | "\(.number)\t\(.title | if length > 42 then .[0:41] + "…" else . end)"' || rc=$?
  [[ $rc -eq 0 ]] || rm -f "$1"
  return 0
}
mkdir -p .sandcastle/logs
afklog_fetch_titles "$AFKLOG_TITLEMAP"
afkrunlog_header "$AFKLOG" "$IMG"
if [[ -n "${ENV_LEGACY_KEY_WARNING:-}" ]]; then
  printf '%s\n' "$ENV_LEGACY_KEY_WARNING" >> "$AFKLOG"
fi
_recnote=""
if ! _recnote="$(afkreport_reconcile "$AFKREPORT_HOSTBRANCH" "$AFKLOG")"; then
  warn "afkreport_reconcile failed for $AFKREPORT_HOSTBRANCH — the run starts without its reconciliation note."
fi
if [[ -n "$_recnote" ]]; then info "$_recnote"; fi
info "AFK run starting (image $IMG) — human log: $AFKLOG"
[[ -x node_modules/.bin/tsx ]] || die "node_modules/.bin/tsx is missing — the AFK run never fetches it; install the dependencies on the host before launching"; RC=0
PATH="$PWD/bin/lib/gitshim:$PATH" afk_run_logged "$AFKLOG" "$AFKLOG_AWK" "$AFKLOG_TITLEMAP" \
  npx --offline --no tsx .sandcastle/main.mts "${ARGS[@]+"${ARGS[@]}"}" || RC=$?
ERRCAP="$(afkrunlog_errcap)"
if [[ "$RC" -eq 130 || "$RC" -eq 143 ]]; then
  afkrunlog_cleanup
  exit "$RC"
fi
if SYNC_BRANCH="$(afksync_scan "$ERRCAP")"; then
  if git rev-parse -q --verify MERGE_HEAD >/dev/null 2>&1; then MID=1; else MID=0; fi
  _rsz="$(wc -c <"$AFKLOG" 2>/dev/null)" || _rsz=0
  afkreport_sync_failed "$SYNC_BRANCH" "$AFKREPORT_HOSTBRANCH" "$AFKLOG"
  afkrunlog_echo_since "$AFKLOG" "$_rsz"
  afksync_guide "$SYNC_BRANCH" "$MID" "$AFKLOG"
  warn "captured run output kept at $ERRCAP — paste it on the issue if you report the failure."
  exit "$RC"
fi
_rsz="$(wc -c <"$AFKLOG" 2>/dev/null)" || _rsz=0
afkreport_emit "$AFKREPORT_BASE" "$AFKREPORT_HOSTBRANCH" "$AFKLOG"
afkrunlog_echo_since "$AFKLOG" "$_rsz"
if [[ "$RC" -eq 0 ]]; then
  afklogrotate_run "$AFKLOG"
fi
afkrunlog_cleanup
if [[ "$RC" -ne 0 ]]; then
  info "AFK run finished — exit $RC (details: $AFKLOG)"
fi
exit "$RC"
