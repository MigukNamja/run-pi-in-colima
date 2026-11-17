#!/usr/bin/env bash
# afk.sh — one command to kick off an AFK (headless) sandcastle run.
#
#   ./bin/afk.sh            build the image if needed, then run the queue
#   ./bin/afk.sh --rebuild  force a TRUE rebuild: defeats the layer cache, ID-verified (#153)
#   ./bin/afk.sh --name w   # label the tailnet name (inert today: the AFK image ships no
#                           #   tailscale binaries, #219 — same contract as bin/tui.sh, #242)
#   npm run afk             alias for ./bin/afk.sh
#
# Preflights docker + the credential-proxy store via the key gate's module
# (bin/lib/envcheck.sh — one rule, three thin adapters): permissions (0600,
# fail-closed, #126), the forward vocabulary and the module-owned agreement
# check (models.json's shape gates: ""/!command/literal refuse; spec §4.3).
# Builds the AFK image from
# Dockerfile.afk only when its inputs changed (hash: .image-build-hash-afk,
# the same build-if-needed module (bin/lib/imagebuild.sh) bin/init-repo.sh
# sources, so the two never disagree) or the host's pi state drifted since
# the last build (pi-state gate #153: pi floats to the registry at build
# time; a host `pi update` forces a CACHE-DEFEATING rebuild at the next
# launch — a cached replay would keep the frozen pi layer), smoke-tests a
# fresh build (gh present,
# pi config dir writable, entrypoint wrapper in place — config is NOT baked,
# models.json/advisor.json are mounted at container start and
# copied in by the wrapper),
# then runs main.mts — without exec (#162): both streams stream live, are
# teed to a capture file, and a failed sync merge (the upstream runner
# swallows git's real error and dies in a (FiberFailure) SyncError wall) is
# answered by bin/lib/afksync.sh's recovery guide instead, with the child's
# exit code preserved and the capture kept as evidence on a match. After the
# run, a deterministic issue report lands in the human log (bin/lib/
# afkreport.sh, #181): one close banner per issue the synced commit subjects
# attribute (tracker state via gh, best-effort), plus the run-end summary —
# independent of any agent marker. While the run is in flight, a bounded
# background watcher (#186) follows the runner's own per-run log through the
# decorator's select mode once the startup pair names it: file logging routes
# the banners into that file (the child's stdout carries only the pair), the
# tail admits the five banner shapes only and drops the firehose, a
# byte-window re-chunker (#266, bin/lib/afkmark.mjs) cuts each complete
# marker occurrence free of the newline-less fused record the model's prose
# streams into — a pipe-bound awk cannot emit an unterminated record, so
# without the cut the ▶ banner stalls until end of turn —, and the launcher
# stops the tail before any post-run sink appends. The tail resumes
# at THIS launch's pre-spawn snapshot edge, never byte 0 (#253 replay guard:
# the per-run log is branch-stable and append-mode, so a byte-0 tail replayed
# every prior run's banner shapes through today's title map — the
# "[title unresolved]"/replayed-banners divergence this launcher fixes). And
# the console is a FILTERED view of the human log (#263): a fourth afklog.awk
# stage (mode=console) closes every terminal-feeding stream — both child
# chains, the per-run-log tail, the post-run sink echoes — admitting only the
# four signals (issue picked, issue closed, one line per error, run finished);
# the log keeps every byte. A SUCCESSFUL run
# then rotates the finished human log to a timestamped archive
# (bin/lib/afklogrotate.sh, #233: keep-last-10) and leaves a one-line pointer,
# so no launch starts against a previous run's transcript; failure paths
# rotate nothing (evidence). run() never builds (spec §4) and main.mts pins the image
# tag, so the tag is parsed FROM main.mts — the launcher cannot build a tag the
# runner won't use. Keys come only from the credential-proxy store; host env is never
# inherited (main.mts deletes the leak paths itself).
set -euo pipefail

G=$'\033[32m'; Y=$'\033[33m'; R=$'\033[31m'; O=$'\033[0m'
info() { printf '%s\n' "${G}==>${O} $*"; }
warn() { printf '%s\n' "${Y}WARNING:${O} $*" >&2; }
die()  { printf '%s\n' "${R}ERROR:${O} $*" >&2; exit 1; }

cd "$(dirname "${BASH_SOURCE[0]}")/.."

source bin/lib/launcherlib.sh 2>/dev/null \
  || die "bin/lib/launcherlib.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)."

launcher_parse_args "help probe model" "$@"

if [[ $PROBE -eq 1 ]]; then
  if [[ ${#ARGS[@]} -eq 0 && $NAME_GIVEN -eq 0 && $REBUILD -eq 0 ]]; then
    launcher_stage_name inert
    launcher_preflight
    printf '%s\n' "AFK preflight: OK"
    exit 0
  fi
  die "the preflight probe combines with nothing — re-run ./bin/afk.sh --preflight alone; --name and --rebuild belong to a real launch."
fi

launcher_stage_name inert

launcher_preflight
[[ ! -f .sandcastle/humanonlymounts.mjs ]] || node .sandcastle/humanonlymounts.mjs --check-review-chain . || die "the AFK run needs the code-review chain (skill tool, code-review skill, subagent extension, reviewer agent) — the error above names the missing piece; run bin/init-repo.sh to provision the shipped parts, then relaunch."
grep -q 'gh issue list' .sandcastle/prompt.md 2>/dev/null \
  || warn ".sandcastle/prompt.md has no 'gh issue list' snippet (blank template?) — the run would start with an empty task."

source bin/lib/advisorstage.sh 2>/dev/null \
  || die "bin/lib/advisorstage.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)."
advisorstage_promote || warn "advisor config promotion failed — the launch continues with the config already staged."

source bin/lib/gitleakspin.sh 2>/dev/null || true
if command -v gitleakspin_notice >/dev/null 2>&1; then
  gitleakspin_notice
  ( gitleakspin_refresh ) </dev/null >/dev/null 2>&1 &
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
  bounded_gh "$1" "${AFKLOG_TITLEMAP_TIMEOUT:-10}" \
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
_recnote="$(afkreport_reconcile "$AFKREPORT_HOSTBRANCH" "$AFKLOG")" || true
if [[ -n "$_recnote" ]]; then info "$_recnote"; fi
info "AFK run starting (image $IMG) — human log: $AFKLOG"
[[ -x node_modules/.bin/tsx ]] || die "node_modules/.bin/tsx is missing — the AFK run never fetches it; install the dependencies on the host before launching"; RC=0
afk_run_logged "$AFKLOG" "$AFKLOG_AWK" "$AFKLOG_TITLEMAP" \
  npx --offline --no tsx .sandcastle/main.mts "${ARGS[@]+"${ARGS[@]}"}" || RC=$?
ERRCAP=$AFKRUNLOG_ERRCAP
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
