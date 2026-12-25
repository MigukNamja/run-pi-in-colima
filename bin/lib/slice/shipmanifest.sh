
SHIPMANIFEST_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SHIPMANIFEST_DIR/shipmanifestlib/generated.sh" || return 1

SHIPMANIFEST_ENTRIES=(
  "bin/afk.sh"
  "bin/tui.sh"
  "bin/lib/launchersession.sh"
  "bin/lib/launcherlib.sh"
  "bin/lib/launcherprelude.sh"
  "bin/lib/advisorstage.sh"
  "bin/lib/secretgate.sh"
  "bin/lib/verdicts.sh"
  "bin/lib/seamcontract.sh"
  "bin/lib/envcheck.sh"
  "bin/lib/envchecklib/die.sh"
  "bin/lib/envchecklib/providerdoc.sh"
  "bin/lib/envchecklib/value.sh"
  "bin/lib/envchecklib/store.sh"
  "bin/lib/envchecklib/forward.sh"
  "bin/lib/envchecklib/proxygate.sh"
  "bin/lib/envchecklib/agreement.sh"
  "bin/lib/herdrrelease.sh" "bin/lib/repowisepin.sh"
  "bin/lib/image/imagebuild.sh" "bin/lib/image/imagebuildlib/build.sh" "bin/lib/image/imagebuildlib/smoke.sh" "bin/lib/image/imagebuildlib/pistate.sh"
  "bin/lib/image/pimirror.sh" "bin/lib/image/pimirrorlib/stamp.sh" "bin/lib/image/pimirrorlib/pkg.sh" "bin/lib/image/pimirrorlib/drift.sh" "bin/lib/image/pimirrorlib/refresh.sh"
  "bin/lib/nodedeps.sh"
  "bin/lib/platform.sh"
  "bin/lib/safeinstall.sh"
  "bin/lib/tsname.sh"
  "bin/lib/boundedrun.sh"
  "bin/lib/gitleakspin.sh"
  "bin/lib/zanitynotice.sh"
  "bin/lib/afksync.sh"
  "bin/lib/afklog.awk"
  "bin/lib/afkmark.mjs"
  "bin/lib/afkreport.sh" "bin/lib/afkreportlib/banner.sh" "bin/lib/afkreportlib/tracker.sh" "bin/lib/afkreportlib/attribution.sh" "bin/lib/afkreportlib/reconcile.sh" "bin/lib/afkreportlib/staged.sh"
  "bin/lib/afklogrotate.sh"
  "bin/lib/afkrunlog.sh"
  "bin/lib/afkpostrun.sh"
)

SHIPMANIFEST_GENERATED=(
  "bin/lib/image/pimirrorlib/stampvalues.sh"
)

AFK_MODULES_SHIPPED=(
  "afklock.mjs" "signalpolicy.mjs" "afksync.mjs" "afkqueue.mjs" "proxylifecycle/proxylifecycle.mjs" "proxylifecycle/proxylifecycle-signalpolicy.mjs" "proxylifecycle/proxylifecycle-shared.mjs" "proxylifecycle/proxylifecycle-derive.mjs"
  "proxylifecycle/proxylifecycle-store.mjs" "proxylifecycle/proxylifecycle-config.mjs" "proxylifecycle/proxylifecycle-validate.mjs" "proxylifecycle/proxylifecycle-docker.mjs" "proxylifecycle/proxylifecycle-postmortem.mjs"
  "proxylifecycle/proxylifecycle-lifecycle.mjs" "proxylifecycle/proxylifecycle-migrate.mjs" "proxylifecycle/proxylifecycle-bootstrap.mjs" "proxylifecycle/proxylifecycle-smoke.mjs" "proxylifecycle/proxylifecycle-egress.mjs" "proxylifecycle/proxylifecycle-github.mjs" "proxylifecycle/proxylifecycle-npm.mjs" "proxylifecycle/proxylifecycle-ghrw.mjs"  "proxylifecycle/proxylifecycle-obsidian.mjs" "proxylifecycle/proxylifecycle-egresslog.mjs" "proxylifecycle/proxylifecycle-egressproxy.mjs" "proxylifecycle/proxylifecycle-cli.mjs"
  "forwards.mjs" "vmguard.mjs" "vmguard-docker.mjs" "diffcov.mjs" "diffcovscope.mjs" "diffcovdiff.mjs" "diffcovjudge.mjs" "diffcovpass.mjs" "diffcovmoved.mjs" "diffcovremoved.mjs" "diffcovtrailers.mjs" "diffcovmovedscope.mjs" "diffcovrefuse.mjs" "freeids.mjs" "freeidsglobals.mjs" "freeidsparse.mjs" "freeidsscope.mjs" "humanonlymounts.mjs" "humanonlydenial.mjs" "sessionrecord.mjs"
  "watchdogcapture.mjs" "watchdog-sample.mjs" "watchdogproc.mjs" "watchdogtree.mjs" "watchdogevidence.mjs" "watchdogreport.mjs" "afkblame.mjs" "afkparked.mjs" "afkparked-lib.mjs" "afkred.mjs" "afkparkrelabel.mjs" "afkparkdecline.mjs" "afkparkflow.mjs" "afkepilogue.mjs" "afkgit.mjs" "afkbugbody.mjs" "afkmergebug.mjs" "afkoutcome.mjs" "afkpick.mjs" "afkdeepgate.mjs"
  "afksync/afksync-base.mjs" "afksync/afksync-bounded.mjs" "afksync/afksync-containerveto.mjs" "afksync/afksync-copytree.mjs" "afksync/afksync-gatelog.mjs" "afksync/afksync-capturefiles.mjs" "afksync/afksync-captureglobs.mjs" "afksync/afksync-capturerun.mjs" "afksync/afksync-coveragegate.mjs" "afksync/afksync-coveragerefusal.mjs" "afksync/afksync-deepgate.mjs" "afksync/afksync-deeprecord.mjs" "afksync/afksync-domains.mjs" "afksync/afksync-endofrun.mjs" "afksync/afksync-freeids.mjs" "afksync/afksync-freshness.mjs" "afksync/afksync-gates.mjs" "afksync/afksync-gatetree.mjs" "afksync/afksync-imageown.mjs" "afksync/afksync-landing.mjs" "afksync/afksync-merge.mjs" "afksync/afksync-mergedtree.mjs" "afksync/afksync-rebase.mjs" "afksync/afksync-reconcile.mjs" "afksync/afksync-refusal.mjs" "afksync/afksync-shape.mjs" "afksync/afksync-staging.mjs" "afksync/afksync-suitecfg.mjs" "afksync/afksync-suiterun.mjs" "afksync/afksync-wholetree.mjs" "afkq/afkq-actions.mjs" "afkq/afkq-banner.mjs" "afkq/afkq-baseline.mjs" "afkq/afkq-baselineparse.mjs" "afkq/afkq-baselinerange.mjs" "afkq/afkq-baselinerecord.mjs" "afkq/afkq-candidateartifact.mjs" "afkq/afkq-candidaterecord.mjs" "afkq/afkq-candidaterun.mjs" "afkq/afkq-candidateselect.mjs" "afkq/afkq-close.mjs" "afkq/afkq-closeticket.mjs" "afkq/afkq-constants.mjs" "afkq/afkq-containerprobe.mjs" "afkq/afkq-declaredred.mjs" "afkq/afkq-escalate.mjs" "afkq/afkq-earlyabsorb.mjs" "afkq/afkq-consoleline.mjs" "afkq/afkq-umbrella.mjs" "afkq/afkq-parents.mjs" "afkq/afkq-scopeguard.mjs" "afkq/afkq-exit.mjs" "afkq/afkq-exitlanding.mjs" "afkq/afkq-gh.mjs" "afkq/afkq-guards.mjs" "afkq/afkq-labels.mjs" "afkq/afkq-landingcandidate.mjs" "afkq/afkq-loop.mjs" "afkq/afkq-mainred-evidence.mjs" "afkq/afkq-mainred.mjs" "afkq/afkq-nightreport.mjs" "afkq/afkq-outcomes.mjs" "afkq/afkq-phases-baseline.mjs" "afkq/afkq-phases-candidate.mjs" "afkq/afkq-probeartifact.mjs" "afkq/afkq-probered-evidence.mjs" "afkq/afkq-probered.mjs" "afkq/afkq-proberefusal.mjs" "afkq/afkq-probeverdict.mjs" "afkq/afkq-prompt.mjs" "afkq/afkq-callinventory.mjs" "afkq/afkq-review.mjs" "afkq/afkq-reporttext.mjs" "afkq/afkq-runaction.mjs" "afkq/afkq-session.mjs" "afkq/afkq-settings.mjs" "afkq/afkq-setup.mjs" "afkq/afkq-startup.mjs" "afkq/afkq-summary.mjs" "afkq/afkq-sweep.mjs" "afkq/afkq-softlimit.mjs" "afkq/afkq-waivers.mjs"
)

HOST_ONLY_FOLDERS=(
  "comment-gate"
  "scanners"
)

RENDERED_SERVICE_MODULES=(
  "herdr-broker/herdr-broker.mjs"
  "herdr-broker/herdr-broker-auth.mjs"
  "herdr-broker/herdr-broker-connection.mjs"
  "herdr-broker/herdr-broker-context.mjs"
  "herdr-broker/herdr-broker-inspect.mjs"
  "herdr-broker/herdr-broker-listen.mjs"
  "herdr-broker/herdr-broker-pause.mjs"
  "herdr-broker/herdr-broker-report.mjs"
  "herdr-broker/herdr-broker-request.mjs"
  "herdr-broker/herdr-broker-resume.mjs"
  "herdr-broker/herdr-broker-session-meta.mjs"
  "herdr-broker/herdr-broker-upstream.mjs"
  "herdr-broker/herdr-broker-watchdog.mjs"
  "herdr-broker/herdr-broker-wire.mjs"
  "herdr/herdr-ladder-channel.mjs"
  "herdr/herdr-ladder-tier.mjs"
  "herdr/herdr-ladder-wire.mjs"
  "herdr/herdr-ladder.mjs"
  "herdr/herdr-signalpolicy.mjs"
  "herdr/herdr-working.mjs"
  "pipatch.mjs"
  "tui.mts"
  "tui-setup.mts"
  "tui-attachgate.mts"
  "tui-herdr.mts"
  "tui-launch.mts"
  "vmguard.mjs"
  "vmguard-docker.mjs"
)

shipmanifest_afk_entries() {
  printf '%s\n' ${AFK_MODULES_SHIPPED[@]+"${AFK_MODULES_SHIPPED[@]}"}
}

shipmanifest_rendered_entries() {
  printf '%s\n' ${RENDERED_SERVICE_MODULES[@]+"${RENDERED_SERVICE_MODULES[@]}"}
}

shipmanifest_service_entries() {
  shipmanifest_afk_entries
  shipmanifest_rendered_entries
}

shipmanifest_host_only_folders() {
  printf '%s\n' ${HOST_ONLY_FOLDERS[@]+"${HOST_ONLY_FOLDERS[@]}"}
}

shipmanifest_service_source() {
  case "$1" in
    proxylifecycle/proxylifecycle*.mjs|forwards.mjs) printf 'credential-proxy\n' ;;
    afkqueue.mjs|afkq/afkq-*.mjs|afksync.mjs|afksync/afksync-*.mjs|afklock.mjs|signalpolicy.mjs|diffcov.mjs|diffcovscope.mjs|diffcovdiff.mjs|diffcovjudge.mjs|diffcovpass.mjs|diffcovrefuse.mjs|diffcovmoved.mjs|diffcovremoved.mjs|diffcovtrailers.mjs|diffcovmovedscope.mjs|freeids.mjs|freeidsglobals.mjs|freeidsparse.mjs|freeidsscope.mjs|humanonlymounts.mjs|humanonlydenial.mjs|sessionrecord.mjs|watchdogcapture.mjs|watchdog-sample.mjs|watchdogproc.mjs|watchdogtree.mjs|watchdogevidence.mjs|watchdogreport.mjs|afkblame.mjs|afkparked.mjs|afkparked-lib.mjs|afkred.mjs|afkparkrelabel.mjs|afkparkdecline.mjs|afkparkflow.mjs|afkepilogue.mjs|afkgit.mjs|afkbugbody.mjs|afkmergebug.mjs|afkoutcome.mjs|afkpick.mjs|afkdeepgate.mjs) printf 'afk-run\n' ;;
    herdr/herdr-*.mjs|herdr-broker/herdr-broker*.mjs) printf 'herdr\n' ;;
    tui.mts|tui-*.mts|pipatch.mjs) printf 'tui-run\n' ;;
    vmguard*.mjs) printf 'vmguard\n' ;;
    *) printf '.sandcastle\n' ;;
  esac
}

shipmanifest_shared_source() {
  case "$1" in
    herdr/herdr-signalpolicy.mjs|proxylifecycle/proxylifecycle-signalpolicy.mjs) printf 'afk-run/src/signalpolicy.mjs\n' ;;
    *) printf '\n' ;;
  esac
}

shipmanifest_shared_reexport() {
  local shared
  shared="$(shipmanifest_shared_source "$1")"
  if [[ -z "$shared" ]]; then printf '\n'; else printf '../%s\n' "${shared##*/}"; fi
}

shipmanifest_write_shared_reexport() {
  local reexport
  reexport="$(shipmanifest_shared_reexport "$2")"
  if [[ -z "$reexport" ]]; then return 1; fi
  printf 'export * from "%s";\n' "$reexport" > "$1"
}

shipmanifest_afk_source() {
  shipmanifest_service_source "$1"
}

shipmanifest_entries() {
  printf '%s\n' ${SHIPMANIFEST_ENTRIES[@]+"${SHIPMANIFEST_ENTRIES[@]}"}
}

shipmanifest_ship() {
  local SRC_DIR="$1" f
  for f in ${SHIPMANIFEST_ENTRIES[@]+"${SHIPMANIFEST_ENTRIES[@]}"}; do
    case "$f" in
      bin/lib/*) : ;;
      *) continue ;;
    esac
    mkdir -p "${f%/*}"
    [[ "$SRC_DIR/${f#bin/}" -ef "$f" ]] || cp "$SRC_DIR/${f#bin/}" "$f"
  done
  shipmanifest_ship_generated "$SRC_DIR"
}

shipmanifest_present() {
  local f gen
  gen="$(shipmanifest_required "$PWD" required)" || return 1
  for f in ${SHIPMANIFEST_ENTRIES[@]+"${SHIPMANIFEST_ENTRIES[@]}"} $gen; do
    if [[ -f $f ]]; then return 0; fi
  done
  return 1
}

shipmanifest_verify() {
  shipmanifest_verify_all
}

shipmanifest_remove_entry() {
  if [[ ! -f $1 ]]; then return 1; fi
  rm -f "$1"
  case "$1" in
    bin/afk.sh|bin/tui.sh) info "removed $1 (launcher — bin/init-repo.sh itself is kept)" ;;
    *)                     info "removed $1 (launcher helper shipped by the installer)" ;;
  esac
}

shipmanifest_remove_files() {
  local f
  for f in "$@"; do
    shipmanifest_remove_entry "$f" || true
  done
}

shipmanifest_prune_dirs() {
  local f
  for f in "$@"; do
    case "$f" in
      bin/lib/*/*)
        local d="${f%/*}"
        while [[ "$d" != bin/lib ]]; do rmdir "$d" 2>/dev/null || break; d="${d%/*}"; done ;;
    esac
  done
  rmdir bin/lib 2>/dev/null || true
}

shipmanifest_remove() {
  local gen entries
  gen="$(shipmanifest_required "$PWD" required)" || return 1
  entries=(${SHIPMANIFEST_ENTRIES[@]+"${SHIPMANIFEST_ENTRIES[@]}"} $gen)
  shipmanifest_remove_files "${entries[@]}"
  shipmanifest_prune_dirs "${entries[@]}"
}
