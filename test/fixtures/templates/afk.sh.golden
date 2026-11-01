#!/usr/bin/env bash
# afk.sh — one command to kick off an AFK (headless) sandcastle run.
#
#   ./bin/afk.sh            build the image if needed, then run the queue
#   ./bin/afk.sh --rebuild  force a TRUE rebuild: defeats the layer cache, ID-verified (#153)
#   ./bin/afk.sh --name w   # label the tailnet name (inert today: the AFK image ships no
#                           #   tailscale binaries, #219 — same contract as bin/tui.sh, #242)
#   npm run afk             alias for ./bin/afk.sh
#
# Preflights docker + .sandcastle/.env via the key gate's module
# (bin/lib/envcheck.sh — one rule, three thin adapters): permissions (0600,
# fail-closed, #126), every key the copied providers' models.json declares
# (collect-all), GH_TOKEN — never echoed — and the module-owned agreement
# check (models.json's declared references == the key names baked into this
# launcher; ""/!command/literal refuse; spec §4.3). Builds the AFK image from
# Dockerfile.afk only when its inputs changed (hash: .image-build-hash-afk,
# the same build-if-needed module (bin/lib/imagebuild.sh) bin/init-repo.sh
# sources, so the two never disagree) or the host's pi state drifted since
# the last build (pi-state gate #153: pi floats to the registry at build
# time; a host `pi update` forces a CACHE-DEFEATING rebuild at the next
# launch — a cached replay would keep the frozen pi layer), smoke-tests a
# fresh build (gh present,
# pi config dir writable, entrypoint wrapper in place — config is NOT baked,
# ADR-0007: models.json/advisor.json are mounted at container start and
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
# runner won't use. Keys come only from .sandcastle/.env; host env is never
# inherited (main.mts deletes the leak paths itself).
set -euo pipefail

G=$'\033[32m'; Y=$'\033[33m'; R=$'\033[31m'; O=$'\033[0m'
info() { printf '%s\n' "${G}==>${O} $*"; }
warn() { printf '%s\n' "${Y}WARNING:${O} $*" >&2; }
die()  { printf '%s\n' "${R}ERROR:${O} $*" >&2; exit 1; }
usage() { awk 'NR==1{next} /^#/{sub(/^# ?/,"");print;next}{exit}' "$0"; }

cd "$(dirname "${BASH_SOURCE[0]}")/.."

REBUILD=0; NAME_GIVEN=0; NAME_RAW=""; ARGS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --rebuild) REBUILD=1 ;;
    --name)
      NAME_GIVEN=1
      if [[ $# -lt 2 || "$2" == --* ]]; then
        die "--name requires a value — pass the label as the next argument (e.g. --name work) or use --name=<label>."
      fi
      NAME_RAW="$2"; shift ;;
    --name=*) NAME_GIVEN=1; NAME_RAW="${1#--name=}" ;;  # #242: = form — same contract
    -h|--help) usage; exit 0 ;;
    *) ARGS+=("$1") ;;
  esac; shift
done

source bin/lib/tsname.sh 2>/dev/null \
  || die "bin/lib/tsname.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)."
if [[ $NAME_GIVEN -eq 1 ]]; then
  TS_LABEL="$(tsname_sanitize "$NAME_RAW")" \
    || die "ERROR: --name \"$NAME_RAW\" sanitizes to an empty tailnet label — pass 1-4 letters/digits (separators map to hyphens), e.g. work or orch."
  info "Tailnet name label: $TS_LABEL (inert: the AFK image ships no tailscale binaries)"
  export TUI_NAME="$TS_LABEL"
fi

command -v docker >/dev/null 2>&1 || die "docker CLI not found — is colima installed? (brew install colima docker && colima start)"
docker info >/dev/null 2>&1 || die "docker daemon unreachable — is colima running? (colima start)"

source bin/lib/nodedeps.sh \
  || die "bin/lib/nodedeps.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)."
nd_require_host_platform node_modules "$(node -p 'process.platform + "-" + process.arch' 2>/dev/null || echo unknown)" "bin/afk.sh"

ENVF=.sandcastle/.env MODELS=.sandcastle/models.json
source bin/lib/envcheck.sh \
  || die "bin/lib/envcheck.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)."
env_check_permissions "$ENVF"
env_require_provider_keys "$ENVF" GREENPT_API_KEY KAPITSA_API_KEY TENSORX_API_KEY
env_require_key "$ENVF" GH_TOKEN
env_assert_key_agreement "$MODELS" GREENPT_API_KEY KAPITSA_API_KEY TENSORX_API_KEY
grep -q 'gh issue list' .sandcastle/prompt.md 2>/dev/null \
  || warn ".sandcastle/prompt.md has no 'gh issue list' snippet (blank template?) — the run would start with an empty task."

MAIN=.sandcastle/main.mts DF=.sandcastle/Dockerfile.afk EPI=.sandcastle/entrypoint.sh MODELS=.sandcastle/models.json HASHF=.sandcastle/.image-build-hash-afk
[[ -f $MAIN ]] || die "$MAIN missing — run bin/init-repo.sh to provision."
[[ -f $DF && -f $EPI ]] || die "AFK image inputs missing ($DF / $EPI) — run bin/init-repo.sh."
[[ -f .sandcastle/afklock.mjs && -f .sandcastle/afksync.mjs ]] || die "AFK runtime modules missing (.sandcastle/afklock.mjs / .sandcastle/afksync.mjs) — run bin/init-repo.sh to provision."
[[ -f $MODELS ]] || die "$MODELS missing — run bin/init-repo.sh to provision (it copies your host ~/.pi/agent/models.json into the repo)."
source bin/lib/imagebuild.sh \
  || die "bin/lib/imagebuild.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)."
source bin/lib/pimirror.sh \
  || die "bin/lib/pimirror.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)."
pimirror_stamp_ok "$DF" "$PIMIRROR_TPL_SHA_DOCKERFILE_AFK" \
  || die "$DF was rendered from an older template — run bin/init-repo.sh to re-render, then relaunch."
PM_ST="$(pimirror_refresh "$DF" cli)" || die "pimirror_refresh failed on $DF (unexpected Dockerfile shape?) — run bin/init-repo.sh to re-render."
if [[ "$PM_ST" == changed ]]; then
  info "Host pi CLI drifted from $DF — re-pinned; image rebuilds this launch."
fi
IMG="$(image_tag_from_runner "$MAIN")"
[[ -n $IMG ]] || die "no sandbox imageName in $MAIN — re-run bin/init-repo.sh (the launcher builds exactly the tag the runner uses)."
H="$(image_hash_compute "$DF" "$EPI")"
PISTATE=.sandcastle/.pi-state-afk
MANIFEST="$(pi_state_manifest "$DF")"
PI_DRIFTED=0
pi_state_fresh "$PISTATE" "$MANIFEST" || PI_DRIFTED=1

if [[ $REBUILD -eq 0 ]] && image_up_to_date "$IMG" "$HASHF" "$H" && pi_state_fresh "$PISTATE" "$MANIFEST"; then
  :
else
  FORCE="$REBUILD"
  if [[ "$PI_DRIFTED" -eq 1 ]]; then
    FORCE=1
    info "Host pi state changed since the last build — forcing a cache-defeating rebuild (#153):"
    pi_state_diff "$PISTATE" "$MANIFEST"
  fi
  info "Building AFK image $IMG (dockerfile: $DF, context: repo root)…"
  image_build_maybe_forced "$IMG" "$FORCE" "$DF"

  info "Smoke test: gh + perms + entrypoint + git credential inside $IMG ..."
  docker run --rm --entrypoint sh --user "$(id -u):$(id -g)" -e HOME=/home/agent "$IMG" -c '
    gh --version >/dev/null 2>&1 || exit 2
    test -x /usr/local/bin/sandcastle-entrypoint.sh || exit 4
    test -w /home/agent/.pi/agent && test ! -e /home/agent/.pi/agent/models.json || exit 3
    pi --version >/dev/null 2>&1 || echo "WARNING: pi --version failed in the image" >&2
    # ADR-0012: the baked git credential must actually WORK, not merely exist —
    # run the helper matrix (github.com answers, other hosts stay silent) and
    # assert the SSH→HTTPS rewrites are in the system gitconfig.
    printf "protocol=https\nhost=github.com\n\n" | GH_TOKEN=smoke-dummy git-credential-sandcastle get | grep -qx "password=smoke-dummy" || exit 5
    printf "protocol=https\nhost=evil.example\n\n" | GH_TOKEN=smoke-dummy git-credential-sandcastle get | grep -q . && exit 5
    git config --system --get credential.helper | grep -qx sandcastle || exit 5
    git config --system --get-regexp "^url\\..*insteadof$" | grep -q "https://github.com/" || exit 5
  ' || die "smoke test failed in $IMG (gh=2, perms=3, entrypoint=4, git credential=5) — inspect: docker run --rm --entrypoint sh $IMG"
  info "smoke test passed (gh present, pi config dir writable, config not baked, entrypoint wrapper in place, git credential wired)."
  image_hash_write "$HASHF" "$H"
  pi_state_write "$PISTATE" "$MANIFEST"
  info "wrote $HASHF + $PISTATE (next run skips the build)."
fi

source bin/lib/afksync.sh \
  || die "bin/lib/afksync.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)."
source bin/lib/afkreport.sh \
  || die "bin/lib/afkreport.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)."
source bin/lib/afklogrotate.sh \
  || die "bin/lib/afklogrotate.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)."
afksync_preflight
afkreport_pin_base
export AFKREPORT_BASE
AFKLOG=.sandcastle/logs/afk.log
AFKLOG_AWK=bin/lib/afklog.awk
[[ -f $AFKLOG_AWK ]] || die "bin/lib/afklog.awk missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)."
AFKLOG_AWK_W=""
if awk -W interactive 'BEGIN{exit 0}' </dev/null 2>/dev/null; then
  AFKLOG_AWK_W="-W interactive"
fi
AFKMARK_ON=""
if command -v node >/dev/null 2>&1 && [[ -f bin/lib/afkmark.mjs ]]; then
  AFKMARK_ON=1
fi
_afkmark_stage() {
  if [[ -n "${AFKMARK_ON:-}" ]]; then
    node bin/lib/afkmark.mjs || true
  else
    cat
  fi
}
AFKLOG_TITLEMAP=.sandcastle/logs/titles.tsv
afklog_fetch_titles() {
  rm -f "$1"
  command -v gh >/dev/null 2>&1 || return 0
  local gpid kpid rc=0
  gh issue list --state open --label ready-for-agent --limit 100 --json number,title \
    --jq '.[] | "\(.number)\t\(.title)"' >"$1" 2>/dev/null &
  gpid=$!
  ( sleep "${AFKLOG_TITLEMAP_TIMEOUT:-10}" && kill "$gpid" 2>/dev/null ) >/dev/null 2>&1 &
  kpid=$!
  wait "$gpid" || rc=$?
  kill "$kpid" 2>/dev/null || true
  wait "$kpid" 2>/dev/null || true
  [[ $rc -eq 0 ]] || rm -f "$1"
  return 0
}
mkdir -p .sandcastle/logs
afklog_fetch_titles "$AFKLOG_TITLEMAP"
RULE55=$(printf '━%.0s' {1..55})
{
  printf '%s\n' "$RULE55"
  printf '%s\n' "▶ AFK RUN — image $IMG"
  printf '%s\n' "  started $(date '+%Y-%m-%dT%H:%M:%S%z') · human log: tail -F $AFKLOG (this file)"
  printf '%s\n' "  queue: open ready-for-agent-labeled issues, picked by the agent in-image — iteration + issue banners land here live as the run works (#186), close banners + summary at run end (#181)"
  printf '%s\n' "  per-run raw log: .sandcastle/logs/<agent-branch>.log (branch-stable name, appended across runs) — exact path printed below when the run starts"
  printf '%s\n' "$RULE55"
  printf '%s\n' ""
} > "$AFKLOG"
_recnote="$(afkreport_reconcile "$AFKREPORT_HOSTBRANCH" "$AFKLOG")" || true
if [[ -n "$_recnote" ]]; then info "$_recnote"; fi
info "AFK run starting (image $IMG) — human log: $AFKLOG"
AFKSYNC_WORK="$(mktemp -d "${TMPDIR:-/tmp}/afksync.XXXXXX")"
ERRCAP="$AFKSYNC_WORK/capture"
DONEF="$AFKSYNC_WORK/stderr-drained"
AFKOUT_DONE="$AFKSYNC_WORK/stdout-drained"
RC=0
#
AFKLOG_RUNLOG_POLL="${AFKLOG_RUNLOG_POLL:-0.5}"
AFKLOG_RUNLOG_POLLS="${AFKLOG_RUNLOG_POLLS:-1200}"
RUNLOG_TAILPID="$AFKSYNC_WORK/runlog-tail.pid"
RUNLOG_DRAINED="$AFKSYNC_WORK/runlog-tail.drained"
AFKLOG_PRESZ="$AFKSYNC_WORK/prespawn-log-sizes.tsv"
: > "$AFKLOG_PRESZ"
for _lg in .sandcastle/logs/*.log; do
  [[ -f $_lg ]] || continue
  _lgsz="$(wc -c <"$_lg" 2>/dev/null)" || _lgsz=0
  printf '%s\t%s\n' "$_lg" "$_lgsz" >> "$AFKLOG_PRESZ"
done
_afklog_echo_since() {
  local now out
  now="$(wc -c <"$1" 2>/dev/null)" || now=0
  if (( now > $2 )); then
    out="$(tail -c +"$(( $2 + 1 ))" -- "$1" 2>/dev/null | awk $AFKLOG_AWK_W -v mode=console -f "$AFKLOG_AWK" 2>/dev/null)" || out=""
    if [[ -n "$out" ]]; then printf '%s\n' "$out"; else tail -c +"$(( $2 + 1 ))" -- "$1" 2>/dev/null || true; fi
  fi
  return 0
}
(
  _rl=""
  _p=0
  while [[ "$_p" -lt "$AFKLOG_RUNLOG_POLLS" ]]; do
    _rl="$(awk '/^  tail -f [^ \t]/{sub(/^  tail -f /,""); print; exit}' "$ERRCAP" 2>/dev/null || true)"
    if [[ -n $_rl ]]; then break; fi
    _p=$((_p + 1))
    sleep "$AFKLOG_RUNLOG_POLL"
  done
  if [[ -n $_rl ]]; then
    _pre="$(awk -F'\t' -v f="$_rl" '$1 == f { print $2; exit }' "$AFKLOG_PRESZ" 2>/dev/null)" || _pre=0
    [[ -n "$_pre" ]] || _pre=0
    sh -c 'echo $$ >"$1"; exec tail -c +"$3" -F -- "$2"' sh "$RUNLOG_TAILPID" "$_rl" "$((_pre + 1))" 2>/dev/null \
      | _afkmark_stage \
      | awk $AFKLOG_AWK_W -v mode=select -v titlemap="$AFKLOG_TITLEMAP" -f "$AFKLOG_AWK" \
      | tee -a "$AFKLOG" \
      | { awk $AFKLOG_AWK_W -v mode=console -f "$AFKLOG_AWK"; touch "$RUNLOG_DRAINED"; }
  fi
) 2>>"$AFKLOG" &
TAILWATCH_PID=$!
npx --yes tsx .sandcastle/main.mts "${ARGS[@]+"${ARGS[@]}"}" > >(tee -a "$ERRCAP" | awk $AFKLOG_AWK_W -v titlemap="$AFKLOG_TITLEMAP" -f "$AFKLOG_AWK" | tee -a "$AFKLOG" | awk $AFKLOG_AWK_W -v mode=console -f "$AFKLOG_AWK"; touch "$AFKOUT_DONE") 2> >(tee -a "$ERRCAP" | awk $AFKLOG_AWK_W -v titlemap="$AFKLOG_TITLEMAP" -f "$AFKLOG_AWK" | tee -a "$AFKLOG" | awk $AFKLOG_AWK_W -v mode=console -f "$AFKLOG_AWK" >&2; touch "$DONEF") || RC=$?
for _ in 1 2 3 4 5 6 7 8 9 10; do [[ -e "$DONEF" && -e "$AFKOUT_DONE" ]] && break; sleep 0.1; done
if [[ -e "$RUNLOG_TAILPID" ]]; then
  kill "$(cat "$RUNLOG_TAILPID" 2>/dev/null)" 2>/dev/null || true
  for _ in 1 2 3 4 5 6 7 8 9 10; do [[ -e "$RUNLOG_DRAINED" ]] && break; sleep 0.1; done
fi
kill "$TAILWATCH_PID" 2>/dev/null || true
[[ -e "$RUNLOG_TAILPID" ]] && kill "$(cat "$RUNLOG_TAILPID" 2>/dev/null)" 2>/dev/null || true
( wait "$TAILWATCH_PID" 2>/dev/null ) || true
if [[ "$RC" -eq 130 || "$RC" -eq 143 ]]; then
  rm -rf "$AFKSYNC_WORK"
  exit "$RC"
fi
if SYNC_BRANCH="$(afksync_scan "$ERRCAP")"; then
  if git rev-parse -q --verify MERGE_HEAD >/dev/null 2>&1; then MID=1; else MID=0; fi
  _rsz="$(wc -c <"$AFKLOG" 2>/dev/null)" || _rsz=0
  afkreport_sync_failed "$SYNC_BRANCH" "$AFKREPORT_HOSTBRANCH" "$AFKLOG"
  _afklog_echo_since "$AFKLOG" "$_rsz"
  afksync_guide "$SYNC_BRANCH" "$MID" "$AFKLOG"
  warn "captured run output kept at $ERRCAP — paste it on the issue if you report the failure."
  exit "$RC"
fi
_rsz="$(wc -c <"$AFKLOG" 2>/dev/null)" || _rsz=0
afkreport_emit "$AFKREPORT_BASE" "$AFKREPORT_HOSTBRANCH" "$AFKLOG"
_afklog_echo_since "$AFKLOG" "$_rsz"
if [[ "$RC" -eq 0 ]]; then
  afklogrotate_run "$AFKLOG"
fi
rm -rf "$AFKSYNC_WORK"
if [[ "$RC" -ne 0 ]]; then
  info "AFK run finished — exit $RC (details: $AFKLOG)"
fi
exit "$RC"
