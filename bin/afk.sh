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

cd "$(dirname "${BASH_SOURCE[0]}")/.."          # repo root

REBUILD=0; NAME_GIVEN=0; NAME_RAW=""; ARGS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --rebuild) REBUILD=1 ;;
    --name)                                     # #242: same label contract as bin/tui.sh,
      NAME_GIVEN=1                              # parsed HERE and stripped from ARGS — main.mts
      if [[ $# -lt 2 || "$2" == --* ]]; then    # gets prompt text, never this flag
        die "--name requires a value — pass the label as the next argument (e.g. --name work) or use --name=<label>."
      fi
      NAME_RAW="$2"; shift ;;
    --name=*) NAME_GIVEN=1; NAME_RAW="${1#--name=}" ;;  # #242: = form — same contract
    -h|--help) usage; exit 0 ;;
    *) ARGS+=("$1") ;;                          # forwarded to main.mts verbatim
  esac; shift
done

# --- tailnet name label (#242): same sanitize/echo/export contract as
# --- bin/tui.sh, before any image work. Inert end-to-end today (the AFK
# --- image ships no tailscale binaries, #219 — main.mts does not forward
# --- TUI_NAME and the entrypoint block never reads it there), so this is
# --- surface uniformity, not behavior — the decided #242 parity; the label
# --- is consumed here and can never leak into main.mts's argv.
source bin/lib/tsname.sh 2>/dev/null \
  || die "bin/lib/tsname.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)."
if [[ $NAME_GIVEN -eq 1 ]]; then
  TS_LABEL="$(tsname_sanitize "$NAME_RAW")" \
    || die "ERROR: --name \"$NAME_RAW\" sanitizes to an empty tailnet label — pass 1-4 letters/digits (separators map to hyphens), e.g. work or orch."
  info "Tailnet name label: $TS_LABEL (inert: the AFK image ships no tailscale binaries)"
  export TUI_NAME="$TS_LABEL"
fi

# --- preflight: docker + the key gate (values never echoed; same matrix as init-repo.sh)
command -v docker >/dev/null 2>&1 || die "docker CLI not found — is colima installed? (brew install colima docker && colima start)"
docker info >/dev/null 2>&1 || die "docker daemon unreachable — is colima running? (colima start)"

# --- shared node_modules (issue #138): the bind mount shows the sandbox the
# --- host's node_modules and vice versa, so a sandbox-side npm install breaks
# --- this host's esbuild. Refuse with the repair before anything else runs.
source bin/lib/nodedeps.sh \
  || die "bin/lib/nodedeps.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)."
nd_require_host_platform node_modules "$(node -p 'process.platform + "-" + process.arch' 2>/dev/null || echo unknown)" "bin/afk.sh"

ENVF=.sandcastle/.env MODELS=.sandcastle/models.json
source bin/lib/envcheck.sh \
  || die "bin/lib/envcheck.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)."
env_check_permissions "$ENVF"            # fail-closed 0600 + existence (#126; was warn-only parity, #114)
env_require_provider_keys "$ENVF" GREENPT_API_KEY KAPITSA_API_KEY TENSORX_API_KEY   # collect-all: one refusal names every bad key
env_require_key "$ENVF" GH_TOKEN         # the AFK slice's token — byte-identical refusal since #56
env_assert_key_agreement "$MODELS" GREENPT_API_KEY KAPITSA_API_KEY TENSORX_API_KEY  # module-owned (#126): ""/!command/literal refuse; declared refs == baked names
# --- sandbox git credential (ADR-0012): none to preflight — the repo-scoped
# --- fine-grained PAT (GH_TOKEN, from the .env gate above) is the credential,
# --- and the credential helper + SSH→HTTPS URL rewrites are baked into the
# --- image at build time (system gitconfig; the smoke test probes them).
grep -q 'gh issue list' .sandcastle/prompt.md 2>/dev/null \
  || warn ".sandcastle/prompt.md has no 'gh issue list' snippet (blank template?) — the run would start with an empty task."

# --- inputs; image tag parsed from the runner (single source of truth) -----------
MAIN=.sandcastle/main.mts DF=.sandcastle/Dockerfile.afk EPI=.sandcastle/entrypoint.sh MODELS=.sandcastle/models.json HASHF=.sandcastle/.image-build-hash-afk
[[ -f $MAIN ]] || die "$MAIN missing — run bin/init-repo.sh to provision."
[[ -f $DF && -f $EPI ]] || die "AFK image inputs missing ($DF / $EPI) — run bin/init-repo.sh."
# #218 defense-in-depth (decision: the install-time import gate is the
# authoritative net; this check exists for repos provisioned before the fix
# landed — they get the named repair, not a raw ERR_MODULE_NOT_FOUND stack).
[[ -f .sandcastle/afklock.mjs && -f .sandcastle/afksync.mjs ]] || die "AFK runtime modules missing (.sandcastle/afklock.mjs / .sandcastle/afksync.mjs) — run bin/init-repo.sh to provision."
# The staged config is a run-time mount (ADR-0007), not an image input — but
# without it the container starts with no provider config, so fail fast with
# the remedy instead of a cryptic sandbox-creation error. The module-owned
# agreement check above (env_assert_key_agreement, #126) already pins the
# declared refs == the baked names, so no inline three-way equality here.
[[ -f $MODELS ]] || die "$MODELS missing — run bin/init-repo.sh to provision (it copies your host ~/.pi/agent/models.json into the repo)."
source bin/lib/imagebuild.sh \
  || die "bin/lib/imagebuild.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)."
source bin/lib/pimirror.sh \
  || die "bin/lib/pimirror.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)."
# ADR-0010 (#153): re-pin the AFK Dockerfile's pi CLI line to the host's
# installed pi version before hashing — a host-side `pi update` changes the
# pinned bytes, so the hash gate below rebuilds the image on this launch.
# Stale-template guard (ADR-0010): the re-pin re-versions but never
# re-renders — refuse a file stamped by an older template.
pimirror_stamp_ok "$DF" "$PIMIRROR_TPL_SHA_DOCKERFILE_AFK" \
  || die "$DF was rendered from an older template — run bin/init-repo.sh to re-render, then relaunch."
PM_ST="$(pimirror_refresh "$DF" cli)" || die "pimirror_refresh failed on $DF (unexpected Dockerfile shape?) — run bin/init-repo.sh to re-render."
if [[ "$PM_ST" == changed ]]; then
  info "Host pi CLI drifted from $DF — re-pinned; image rebuilds this launch."
fi
IMG="$(image_tag_from_runner "$MAIN")"
[[ -n $IMG ]] || die "no sandbox imageName in $MAIN — re-run bin/init-repo.sh (the launcher builds exactly the tag the runner uses)."
H="$(image_hash_compute "$DF" "$EPI")"
# Config files are NOT hash inputs (ADR-0007): they are mounted at container
# start and copied in by the image's entrypoint wrapper — a provider or
# advisor edit never rebuilds the image.
# pi-state gate (#153): pi itself floats at BUILD time (`npm install -g`), and
# docker's layer cache keys on the command string — never the registry — so a
# drift-triggered rebuild must DEFEAT the cache or it replays the frozen pi
# layer. The AFK image bakes no pi-packages (no `pi install` layer —
# pi_state_packages finds none), so the manifest is the host pi version only;
# a host `pi update` is followed at the next launch. Recorded in
# .sandcastle/.pi-state-afk at build time.
PISTATE=.sandcastle/.pi-state-afk
MANIFEST="$(pi_state_manifest "$DF")"
PI_DRIFTED=0
pi_state_fresh "$PISTATE" "$MANIFEST" || PI_DRIFTED=1

# --- build ONE-TIME / only when inputs changed or pi-state drifted (hash and
# --- state written only after a fully verified build, so a failed build
# --- retries next time) ----------------------------------------------
if [[ $REBUILD -eq 0 ]] && image_up_to_date "$IMG" "$HASHF" "$H" && pi_state_fresh "$PISTATE" "$MANIFEST"; then
  : # #263: the up-to-date launch prints ONE console line (below); this note is collapsed into it.
else
  FORCE="$REBUILD"
  if [[ "$PI_DRIFTED" -eq 1 ]]; then
    FORCE=1
    info "Host pi state changed since the last build — forcing a cache-defeating rebuild (#153):"
    pi_state_diff "$PISTATE" "$MANIFEST"
  fi
  info "Building AFK image $IMG (dockerfile: $DF, context: repo root)…"
  image_build_maybe_forced "$IMG" "$FORCE" "$DF"   # FORCE=1: --rebuild or pi-state drift — defeats the layer cache, verifies the ID changed (#153)

  # Smoke test — shape check + container probes (a bad rebuild must fail
  # here, not burn a headless run). pi --version is warn-only, as before.
  # Credential shapes (literal/!command/empty, #91/#113) were already refused
  # pre-build by the module's env_assert_key_agreement (#126). Config is NOT
  # baked (ADR-0007) — the container gets it from the run-time mount via the
  # entrypoint wrapper, so the image checks cover the wrapper and the empty
  # config dir only. (No byte-compare: the mount is trusted.)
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

# --- AFK: works the ticket queue headlessly --------------------------------------
# #263: no console line here — the launch's ONE line prints below, after the
# preflight has had its say (a refused launch must not announce a start).
source bin/lib/afksync.sh \
  || die "bin/lib/afksync.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)."
source bin/lib/afkreport.sh \
  || die "bin/lib/afkreport.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)."
source bin/lib/afklogrotate.sh \
  || die "bin/lib/afklogrotate.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)."
# #158 sync preflight: the run's output sync-merges into THIS clone at end
# of run; a detached/mid-merge/locked/dirty clone makes that merge refuse
# blind — git's real error is swallowed upstream (the SyncError wall).
# Refuse HERE, at launch, with the named repair, before the run burns an
# hour. (Placed after the build/gate section: the keygate's refusal matrix
# is pre-build and stays untouched; a dirty clone discovered after a cold
# image build is the accepted cost of not reshaping the gate's contract.)
afksync_preflight
# #181: pin the sync base BEFORE the child starts — HEAD of the host branch
# at launch bounds the commit range the run-end report attributes, so a
# second run cannot re-report a prior run's issues. Empty globals degrade
# the report to its "sync outcome unknown" wording, never a failed launch.
afkreport_pin_base
# #188: the runner's catch path reconciles from the staging branch against
# THIS pin (commits ahead of the pinned base get synced by the same path) —
# the child inherits it exported; a direct main.mts invocation has no pin and
# falls back to HEAD.
export AFKREPORT_BASE
# #179 human log: one stable, DECORATED file — tail -F never re-points and -F
# survives the per-launch truncation. Lives under logs/ (gitignored,
# machine-local), NOT in AFKSYNC_WORK, so the Ctrl-C cleanup keeps it; two
# concurrent runs interleave into it (accepted — the runner's own per-run
# logs stay the authoritative per-run record). The decorator (afklog.awk,
# test-pinned) only ever ADDS banner lines: the tee FIRST in each chain fills
# the raw capture the sync scan greps (#158/#162) — signatures can never be
# mangled — the LAST tee fills the human log; a #263 FOURTH stage (mode=console) filters the terminal.
AFKLOG=.sandcastle/logs/afk.log
AFKLOG_AWK=bin/lib/afklog.awk
[[ -f $AFKLOG_AWK ]] || die "bin/lib/afklog.awk missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)."
# #253: EVERY decorated line in this launcher crosses an awk in a pipe, and
# mawk — the Debian/Ubuntu default — holds pipe-buffered output until EOF
# even when the program calls fflush() after every print (verified live:
# a fed line crosses `cat` and `tee` in ~2ms but sits in mawk until close).
# The #179/#186 liveness design depends on per-line flush, so on a mawk host
# the launch resolves `awk -W interactive` before anything streams: the -W
# word forces line-buffered output on mawk, gawk tolerates the unknown word
# (warns, already flushes per print), and a strict POSIX awk (BSD) errors on
# it — the probe falls back to plain awk, whose fflush() that awk family
# honors. Neither delay was the old #181 noise: this is why the console and
# the human log both fell silent mid-run while the child ran on.
AFKLOG_AWK_W=""
if awk -W interactive 'BEGIN{exit 0}' </dev/null 2>/dev/null; then
  AFKLOG_AWK_W="-W interactive"
fi
# #266: the byte-window marker stage, the select tail's re-chunker. The
# model's streamed prose carries no \n for whole stretches, so its AFK▶/AFK✔/
# AFK⏸/AFK✘ markers land in the per-run log as the head of one giant
# UNTERMINATED line — and POSIX awk in a PIPE cannot emit a record until its
# terminating newline: the ▶ ISSUE banner stalled for the whole working phase
# (the #253 liveness residual; the committed select tests used
# newline-terminated stubs and could not see it). The stage re-chunks the
# tail's byte stream: a complete marker occurrence (glyph + ' #' + digits +
# terminator) is cut free and newline-terminated ON ARRIVAL, so the select
# awk renders its banner immediately; the fused remainder keeps flowing and
# stays dropped (a later record never re-matches — exactly one banner per
# marker). afklog.awk's grammar is untouched — banner shapes, resolved()
# fallback and titlemap rendering stay its; this stage only moves WHEN a
# render may fire, never what. Raw capture and child-stream pass-through are
# untouched (a file-tail-only stage; the child's stdout never carries the
# shapes). Fail-open: without node or the script the stage degrades to plain
# cat — today's behavior, never a failed launch; a reader that dies mid-run
# ends its stage (|| true keeps pipefail quiet) and the chain drains.
AFKMARK_ON=""
if command -v node >/dev/null 2>&1 && [[ -f bin/lib/afkmark.mjs ]]; then
  AFKMARK_ON=1
fi
_afkmark_stage() {   # one pipeline shape for both postures — an empty expansion would leave `| |`
  if [[ -n "${AFKMARK_ON:-}" ]]; then
    node bin/lib/afkmark.mjs || true
  else
    cat
  fi
}
# #193: the only trusted payload in an agent marker is the issue number —
# the live run fused a marker into the next sentence (no trailing newline),
# and the prefix-anchored matcher once rendered five sentences of model prose
# inside a banner. So the banner TITLE comes from the tracker, not the model:
# this best-effort fetch grabs the same queue the agent picks from into a
# launch-scoped map the decorator loads at BEGIN. A gh hiccup must never
# block or fail the launch — bounded by the afkreport_gh_state watchdog
# pattern, missing gh or a failed fetch degrades to the decorator's
# truncation fallback (no map file at all).
AFKLOG_TITLEMAP=.sandcastle/logs/titles.tsv
afklog_fetch_titles() { # $1 = map path; best-effort, never fails the launch
  rm -f "$1"            # a stale map from a previous launch must not survive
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
  [[ $rc -eq 0 ]] || rm -f "$1"   # a partial/failed fetch is no map at all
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
# #262: the prior run's refusal record, resolved at launch — after the base
# pin (the host branch is known) and the header write (the log exists). The
# reconciled/deleted notes land in the log as a banner AND on the console
# via the launcher's info voice — a launcher-side event, outside the #263
# child-stream filter (the R2/#253 visibility precedent). Still-stranded
# stays silent (the next refused banner reports the work). Best-effort:
# never a failed launch, a corrupt record degrades to silence.
_recnote="$(afkreport_reconcile "$AFKREPORT_HOSTBRANCH" "$AFKLOG")" || true
if [[ -n "$_recnote" ]]; then info "$_recnote"; fi
# #263: the ONE steady-state launch line — the skip-build note, the old
# run-starting banner and the log pointer collapse into it.
info "AFK run starting (image $IMG) — human log: $AFKLOG"
# #162: the runner's sync merge onto main fails upstream with git's real
# error swallowed — a (FiberFailure) SyncError wall whose embedded retry
# runbook breaks on a mid-merge state. So: no exec (there must be a post-run
# moment) — BOTH streams stream live and are teed to one capture file (the
# incident transcript does not establish which fd the wall lands on; the
# signature grep does not care), and the capture is scanned UNCONDITIONALLY
# (except interrupts): gating the scan on a non-zero exit would create a
# silent-dead-feature mode if upstream ever printed the wall and exited 0.
# A match prints the recovery guide (guide, not auto-repair: this launcher
# never runs git, never deletes, never retries) and KEEPS the capture —
# evidence preservation; anything else cleans up. The child's exit code is
# preserved exactly in every path. (The #160 ERR trap is installer-only —
# this launcher is set -euo pipefail + explicit ||, so the trap can never
# fire before the scan.)
AFKSYNC_WORK="$(mktemp -d "${TMPDIR:-/tmp}/afksync.XXXXXX")"   # unique per launch: concurrent AFK sessions never share a capture
ERRCAP="$AFKSYNC_WORK/capture"
DONEF="$AFKSYNC_WORK/stderr-drained"
AFKOUT_DONE="$AFKSYNC_WORK/stdout-drained"   # #181: the report must append AFTER both tees drain, not just stderr's
RC=0
# #186 live banners: file logging (the run() default) routes the Iteration
# heartbeats, the completion line and the agent's AFK▶/AFK✔/AFK⏸ markers into
# the runner's per-run log — branch-stable by construction
# (sanitizeBranchForFilename: afk/staging → afk-staging.log) and written
# append-only ({ flag: "a" } — #253 triage, quoted from the runner package),
# so the file accumulates every past run's sections. The child's stdout
# carries only the startup pair, so the #179 decorator on the stream chains
# never fires between the header and the run-end report. A background watcher
# polls the capture (tee-first: the tail only READS the pair, the capture
# stays the child's bytes) for that pair — printFileDisplayStartup names the
# per-run log — and tails the file through the decorator's SELECT mode: same
# five banner shapes, unknown lines DROPPED (the per-run log is the full
# prose firehose; the pass-through contract is a child-stream contract and
# stays on the chains above).
#
# #253 R1 replay guard: the tail starts at THIS launch's pre-spawn snapshot
# edge, never byte 0 — the old -n +1 catch-up predated the branch-stable log
# (it was designed against #186's fresh per-launch file, where byte 0 meant
# "this run so far") and against append-mode history it decorated every
# prior run's banners through today's title map: historical issues closed by
# then miss the map, so every old pick rendered truncated model text +
# "[title unresolved]". The snapshot below records each existing
# .sandcastle/logs/*.log's byte size BEFORE the child spawns; at pair
# discovery the watcher resumes the named file at snapshot+1 (tail -c +K is
# 1-based: K = snapshot+1 skips exactly the K-1 bytes written before this
# launch). A path absent at snapshot resolves to 0 → -c +1 → the whole file
# (a first run's case, and a fresh per-run log is all this launch's bytes
# anyway). Every byte the current launch appends — the poll-delayed early
# banners included — lands after the offset, so the catch-up property is
# kept without the replay. If the named file is recreated mid-watch, tail's
# own -F convergence applies (it announces the truncation on stderr —
# discarded by the redirect below — dumps the new content from byte 1, and
# keeps following); in practice only the runner appends here (append-mode
# writes) and #233 rotates afk.log, never a per-run log. Bounded poll
# (AFKLOG_RUNLOG_POLL × AFKLOG_RUNLOG_POLLS, overridable for tests): a
# drifted runner degrades to today's behavior, never a hang. The launcher
# stops the tail below, before any post-run sink appends; a real Ctrl-C
# kills the process group — launcher, watcher, tail — so nothing orphans and
# no report runs at all.
AFKLOG_RUNLOG_POLL="${AFKLOG_RUNLOG_POLL:-0.5}"
AFKLOG_RUNLOG_POLLS="${AFKLOG_RUNLOG_POLLS:-1200}"
RUNLOG_TAILPID="$AFKSYNC_WORK/runlog-tail.pid"
RUNLOG_DRAINED="$AFKSYNC_WORK/runlog-tail.drained"
# R1 sample, BEFORE the child spawns (this loop runs in the parent, between
# the watcher definitions and the spawn): name ⇒ byte size for every log the
# staging area holds right now. Concurrent runs already share afk.log by the
# accepted #179 mode, and the single-flight lock (.sandcastle/afk.lock)
# blocks a second AFK launch, so a same-path collision inside the
# snapshot→discovery window is not a reachable shape.
AFKLOG_PRESZ="$AFKSYNC_WORK/prespawn-log-sizes.tsv"
: > "$AFKLOG_PRESZ"
for _lg in .sandcastle/logs/*.log; do
  [[ -f $_lg ]] || continue   # no matches yet — the literal glob
  _lgsz="$(wc -c <"$_lg" 2>/dev/null)" || _lgsz=0
  printf '%s\t%s\n' "$_lg" "$_lgsz" >> "$AFKLOG_PRESZ"
done
# R2 (#253) post-run sink echo, filtered (#263): the sinks that append the
# human log after the child exits (run-end report, sync-failed banner) are
# re-printed (tail from a size sampled immediately before the sink ran; the
# same 1-based -c +K edge as R1) THROUGH the mode=console filter. Fail-open
# (#263): a failing filter — or one that legitimately admits nothing —
# degrades to the unfiltered tail (verbose, never silent). Reads only — the
# log receives every line exactly once; (command substitution eats trailing
# blank lines — a console-view nicety only, the log's bytes are untouched).
_afklog_echo_since() { # $1 = log path, $2 = byte size sampled before the sink ran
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
    # R1: resume at this launch's pre-spawn snapshot edge — prior runs'
    # sections (everything before the snapshot) stay out of afk.log and the
    # console; every byte this launch appends is admitted, banners the poll
    # missed included. Missing row → 0 → -c +1 → the whole file. The
    # drained-touch is owned by the pipeline's last stage, so it still fires
    # if this watcher subshell is killed while the tail drains. The PID file
    # records the tail's own PID: bash's $$ would name the launcher, so the
    # writer is a POSIX sh that echoes its own $$ and execs into tail.
    _pre="$(awk -F'\t' -v f="$_rl" '$1 == f { print $2; exit }' "$AFKLOG_PRESZ" 2>/dev/null)" || _pre=0
    [[ -n "$_pre" ]] || _pre=0
    sh -c 'echo $$ >"$1"; exec tail -c +"$3" -F -- "$2"' sh "$RUNLOG_TAILPID" "$_rl" "$((_pre + 1))" 2>/dev/null \
      | _afkmark_stage \
      | awk $AFKLOG_AWK_W -v mode=select -v titlemap="$AFKLOG_TITLEMAP" -f "$AFKLOG_AWK" \
      | tee -a "$AFKLOG" \
      | { awk $AFKLOG_AWK_W -v mode=console -f "$AFKLOG_AWK"; touch "$RUNLOG_DRAINED"; }
  fi
# #263 RC-2: the watcher subshell's own stderr lands in the human log, not
# on the console — bash job notices ("Terminated"/"Done") are plumbing.
) 2>>"$AFKLOG" &
TAILWATCH_PID=$!
# The procsubs are forked BEFORE their fd is redirected, so the tee inside
# sees the ORIGINAL stdout/stderr — live streaming is preserved, not looped.
# tee -a on both: two appends never truncate each other regardless of open
# order; line interleaving between the streams is approximate — irrelevant
# to a signature grep.
npx --yes tsx .sandcastle/main.mts "${ARGS[@]+"${ARGS[@]}"}" > >(tee -a "$ERRCAP" | awk $AFKLOG_AWK_W -v titlemap="$AFKLOG_TITLEMAP" -f "$AFKLOG_AWK" | tee -a "$AFKLOG" | awk $AFKLOG_AWK_W -v mode=console -f "$AFKLOG_AWK"; touch "$AFKOUT_DONE") 2> >(tee -a "$ERRCAP" | awk $AFKLOG_AWK_W -v titlemap="$AFKLOG_TITLEMAP" -f "$AFKLOG_AWK" | tee -a "$AFKLOG" | awk $AFKLOG_AWK_W -v mode=console -f "$AFKLOG_AWK" >&2; touch "$DONEF") || RC=$?
# bash does not wait for process substitutions — give BOTH tees a moment to
# finish draining before the run-end report appends (#181: a report racing
# the stdout chain would interleave with the log's tail) and before scanning
# (bounded, then proceed with whatever landed; a lost tail degrades to
# rc 1 → the short pointer line).
for _ in 1 2 3 4 5 6 7 8 9 10; do [[ -e "$DONEF" && -e "$AFKOUT_DONE" ]] && break; sleep 0.1; done
# #186: stop the live per-run-log tail BEFORE any post-run sink write (capture
# scan, sync-failed banner, run-end report) — normal and failed exits both
# pass here (Ctrl-C never reaches this point: the process group dies by
# signal). Kill the tail first — the watcher's pipeline then drains and the
# last stage touches the done file — then stop a watcher that is still
# polling (no pair ever matched). The re-check closes the kill/check window
# where the watcher started the tail in between; a tail missed even then
# follows a dead run's quiesced file and appends nothing.
if [[ -e "$RUNLOG_TAILPID" ]]; then
  kill "$(cat "$RUNLOG_TAILPID" 2>/dev/null)" 2>/dev/null || true
  for _ in 1 2 3 4 5 6 7 8 9 10; do [[ -e "$RUNLOG_DRAINED" ]] && break; sleep 0.1; done
fi
kill "$TAILWATCH_PID" 2>/dev/null || true
[[ -e "$RUNLOG_TAILPID" ]] && kill "$(cat "$RUNLOG_TAILPID" 2>/dev/null)" 2>/dev/null || true
( wait "$TAILWATCH_PID" 2>/dev/null ) || true   # #263 RC-2: the reaping notice is silenced too (belt-and-braces for a still-polling watcher)
if [[ "$RC" -eq 130 || "$RC" -eq 143 ]]; then
  rm -rf "$AFKSYNC_WORK"
  exit "$RC"   # Ctrl-C / TERM — the child already reported; not a failure to explain
fi
if SYNC_BRANCH="$(afksync_scan "$ERRCAP")"; then
  if git rev-parse -q --verify MERGE_HEAD >/dev/null 2>&1; then MID=1; else MID=0; fi
  _rsz="$(wc -c <"$AFKLOG" 2>/dev/null)" || _rsz=0
  afkreport_sync_failed "$SYNC_BRANCH" "$AFKREPORT_HOSTBRANCH" "$AFKLOG"   # #181: the human log states the failed sync deterministically
  _afklog_echo_since "$AFKLOG" "$_rsz"   # R2 (#253), filtered (#263): the console mirrors the banner's signals — the log keeps the only append
  afksync_guide "$SYNC_BRANCH" "$MID" "$AFKLOG"   # #263: the full guide appends to the log; the console keeps the 1-line header
  warn "captured run output kept at $ERRCAP — paste it on the issue if you report the failure."
  exit "$RC"   # capture deliberately NOT deleted: it is the evidence (#158's steps 0–6 need it)
fi
# #181: the deterministic run-end report — per-issue close banners + summary
# derived from the synced commit subjects, tracker state best-effort via gh.
# Never fails the launcher: the module guards every fallible step. R2 (#253),
# filtered (#263): the report echoes through the console filter — signals only.
_rsz="$(wc -c <"$AFKLOG" 2>/dev/null)" || _rsz=0
afkreport_emit "$AFKREPORT_BASE" "$AFKREPORT_HOSTBRANCH" "$AFKLOG"
_afklog_echo_since "$AFKLOG" "$_rsz"   # R2 (#253), filtered (#263): the console mirrors the report's signals only — the log keeps every byte
# #233: a successful run's finished transcript must not present itself as
# current — rotate it to a timestamped archive (keep-last-10) and leave the
# one-line pointer a held `tail -F` sees appear. Success path ONLY: Ctrl-C/TERM
# and the failed-sync path exited above with the log untouched (evidence, R4);
# a non-zero-but-synced run keeps its content too. Never fails the launcher.
if [[ "$RC" -eq 0 ]]; then
  afklogrotate_run "$AFKLOG"   # #263: the rotation pointer stays log-only — the console's run-finished signal is the RUN END echo
fi
rm -rf "$AFKSYNC_WORK"
if [[ "$RC" -ne 0 ]]; then
  # #263 signal 4: a non-zero exit (a banner-less crash included) is never silent.
  info "AFK run finished — exit $RC (details: $AFKLOG)"
fi
exit "$RC"
