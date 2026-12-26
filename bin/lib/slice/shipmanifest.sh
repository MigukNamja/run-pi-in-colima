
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

SHIPMANIFEST_ROUTES=(
  "herdr-broker/herdr-broker.mjs herdr r" "herdr-broker/herdr-broker-auth.mjs herdr r" "herdr-broker/herdr-broker-connection.mjs herdr r" "herdr-broker/herdr-broker-context.mjs herdr r" "herdr-broker/herdr-broker-inspect.mjs herdr r" "herdr-broker/herdr-broker-listen.mjs herdr r" "herdr-broker/herdr-broker-pause.mjs herdr r" "herdr-broker/herdr-broker-report.mjs herdr r"
  "herdr-broker/herdr-broker-request.mjs herdr r" "herdr-broker/herdr-broker-resume.mjs herdr r" "herdr-broker/herdr-broker-session-meta.mjs herdr r" "herdr-broker/herdr-broker-upstream.mjs herdr r" "herdr-broker/herdr-broker-watchdog.mjs herdr r" "herdr-broker/herdr-broker-wire.mjs herdr r" "herdr/herdr-ladder-channel.mjs herdr r" "herdr/herdr-ladder-tier.mjs herdr r"
  "herdr/herdr-ladder-wire.mjs herdr r" "herdr/herdr-ladder.mjs herdr r" "herdr/herdr-signalpolicy.mjs herdr r" "herdr/herdr-working.mjs herdr r" "pipatch.mjs tui-run r" "tui.mts tui-run r" "tui-setup.mts tui-run r" "tui-attachgate.mts tui-run r"
  "tui-herdr.mts tui-run r" "tui-launch.mts tui-run r" "afklock.mjs afk-run a" "signalpolicy.mjs afk-run a" "afksync.mjs afk-run a" "afkqueue.mjs afk-run a" "proxylifecycle/proxylifecycle.mjs credential-proxy a" "proxylifecycle/proxylifecycle-signalpolicy.mjs credential-proxy a"
  "proxylifecycle/proxylifecycle-shared.mjs credential-proxy a" "proxylifecycle/proxylifecycle-derive.mjs credential-proxy a" "proxylifecycle/proxylifecycle-store.mjs credential-proxy a" "proxylifecycle/proxylifecycle-config.mjs credential-proxy a" "proxylifecycle/proxylifecycle-validate.mjs credential-proxy a" "proxylifecycle/proxylifecycle-docker.mjs credential-proxy a" "proxylifecycle/proxylifecycle-postmortem.mjs credential-proxy a" "proxylifecycle/proxylifecycle-lifecycle.mjs credential-proxy a"
  "proxylifecycle/proxylifecycle-migrate.mjs credential-proxy a" "proxylifecycle/proxylifecycle-bootstrap.mjs credential-proxy a" "proxylifecycle/proxylifecycle-smoke.mjs credential-proxy a" "proxylifecycle/proxylifecycle-egress.mjs credential-proxy a" "proxylifecycle/proxylifecycle-github.mjs credential-proxy a" "proxylifecycle/proxylifecycle-npm.mjs credential-proxy a" "proxylifecycle/proxylifecycle-ghrw.mjs credential-proxy a" "proxylifecycle/proxylifecycle-obsidian.mjs credential-proxy a"
  "proxylifecycle/proxylifecycle-egresslog.mjs credential-proxy a" "proxylifecycle/proxylifecycle-egressproxy.mjs credential-proxy a" "proxylifecycle/proxylifecycle-cli.mjs credential-proxy a" "forwards.mjs credential-proxy a" "vmguard.mjs vmguard ar" "vmguard-docker.mjs vmguard ar" "diffcov.mjs afk-run a" "diffcovscope.mjs afk-run a"
  "diffcovdiff.mjs afk-run a" "diffcovjudge.mjs afk-run a" "diffcovpass.mjs afk-run a" "diffcovmoved.mjs afk-run a" "diffcovremoved.mjs afk-run a" "diffcovtrailers.mjs afk-run a" "diffcovmovedscope.mjs afk-run a" "diffcovrefuse.mjs afk-run a"
  "freeids.mjs afk-run a" "freeidsglobals.mjs afk-run a" "freeidsparse.mjs afk-run a" "freeidsscope.mjs afk-run a" "humanonlymounts.mjs afk-run a" "humanonlydenial.mjs afk-run a" "sessionrecord.mjs afk-run a" "watchdogcapture.mjs afk-run a"
  "watchdog-sample.mjs afk-run a" "watchdogproc.mjs afk-run a" "watchdogtree.mjs afk-run a" "watchdogevidence.mjs afk-run a" "watchdogreport.mjs afk-run a" "afkblame.mjs afk-run a" "afkparked.mjs afk-run a" "afkparked-lib.mjs afk-run a"
  "afkred.mjs afk-run a" "afkparkrelabel.mjs afk-run a" "afkparkdecline.mjs afk-run a" "afkparkflow.mjs afk-run a" "afkepilogue.mjs afk-run a" "afkgit.mjs afk-run a" "afkbugbody.mjs afk-run a" "afkmergebug.mjs afk-run a"
  "afkoutcome.mjs afk-run a" "afkpick.mjs afk-run a" "afkdeepgate.mjs afk-run a" "afksync/afksync-base.mjs afk-run a" "afksync/afksync-bounded.mjs afk-run a" "afksync/afksync-containerveto.mjs afk-run a" "afksync/afksync-copytree.mjs afk-run a" "afksync/afksync-gatelog.mjs afk-run a"
  "afksync/afksync-capturefiles.mjs afk-run a" "afksync/afksync-captureglobs.mjs afk-run a" "afksync/afksync-capturerun.mjs afk-run a" "afksync/afksync-coveragegate.mjs afk-run a" "afksync/afksync-coveragerefusal.mjs afk-run a" "afksync/afksync-deepgate.mjs afk-run a" "afksync/afksync-deeprecord.mjs afk-run a" "afksync/afksync-domains.mjs afk-run a"
  "afksync/afksync-endofrun.mjs afk-run a" "afksync/afksync-freeids.mjs afk-run a" "afksync/afksync-freshness.mjs afk-run a" "afksync/afksync-gates.mjs afk-run a" "afksync/afksync-gatetree.mjs afk-run a" "afksync/afksync-imageown.mjs afk-run a" "afksync/afksync-landing.mjs afk-run a" "afksync/afksync-merge.mjs afk-run a"
  "afksync/afksync-mergedtree.mjs afk-run a" "afksync/afksync-rebase.mjs afk-run a" "afksync/afksync-reconcile.mjs afk-run a" "afksync/afksync-refusal.mjs afk-run a" "afksync/afksync-shape.mjs afk-run a" "afksync/afksync-staging.mjs afk-run a" "afksync/afksync-suitecfg.mjs afk-run a" "afksync/afksync-suiterun.mjs afk-run a"
  "afksync/afksync-wholetree.mjs afk-run a" "afkq/afkq-actions.mjs afk-run a" "afkq/afkq-banner.mjs afk-run a" "afkq/afkq-baseline.mjs afk-run a" "afkq/afkq-baselineparse.mjs afk-run a" "afkq/afkq-baselinerange.mjs afk-run a" "afkq/afkq-baselinerecord.mjs afk-run a" "afkq/afkq-candidateartifact.mjs afk-run a"
  "afkq/afkq-candidaterecord.mjs afk-run a" "afkq/afkq-candidaterun.mjs afk-run a" "afkq/afkq-candidateselect.mjs afk-run a" "afkq/afkq-close.mjs afk-run a" "afkq/afkq-closeticket.mjs afk-run a" "afkq/afkq-constants.mjs afk-run a" "afkq/afkq-containerprobe.mjs afk-run a" "afkq/afkq-declaredred.mjs afk-run a"
  "afkq/afkq-escalate.mjs afk-run a" "afkq/afkq-earlyabsorb.mjs afk-run a" "afkq/afkq-consoleline.mjs afk-run a" "afkq/afkq-umbrella.mjs afk-run a" "afkq/afkq-parents.mjs afk-run a" "afkq/afkq-scopeguard.mjs afk-run a" "afkq/afkq-exit.mjs afk-run a" "afkq/afkq-exitlanding.mjs afk-run a"
  "afkq/afkq-gh.mjs afk-run a" "afkq/afkq-guards.mjs afk-run a" "afkq/afkq-labels.mjs afk-run a" "afkq/afkq-landingcandidate.mjs afk-run a" "afkq/afkq-loop.mjs afk-run a" "afkq/afkq-mainred-evidence.mjs afk-run a" "afkq/afkq-mainred.mjs afk-run a" "afkq/afkq-nightreport.mjs afk-run a"
  "afkq/afkq-outcomes.mjs afk-run a" "afkq/afkq-phases-baseline.mjs afk-run a" "afkq/afkq-phases-candidate.mjs afk-run a" "afkq/afkq-probeartifact.mjs afk-run a" "afkq/afkq-probered-evidence.mjs afk-run a" "afkq/afkq-probered.mjs afk-run a" "afkq/afkq-proberefusal.mjs afk-run a" "afkq/afkq-probeverdict.mjs afk-run a"
  "afkq/afkq-prompt.mjs afk-run a" "afkq/afkq-callinventory.mjs afk-run a" "afkq/afkq-review.mjs afk-run a" "afkq/afkq-reporttext.mjs afk-run a" "afkq/afkq-runaction.mjs afk-run a" "afkq/afkq-session.mjs afk-run a" "afkq/afkq-settings.mjs afk-run a" "afkq/afkq-setup.mjs afk-run a"
  "afkq/afkq-startup.mjs afk-run a" "afkq/afkq-summary.mjs afk-run a" "afkq/afkq-sweep.mjs afk-run a" "afkq/afkq-softlimit.mjs afk-run a" "afkq/afkq-waivers.mjs afk-run a"
  "main.mts .sandcastle -"
)

AFK_MODULES_SHIPPED=()
RENDERED_SERVICE_MODULES=()
for _sm_row in ${SHIPMANIFEST_ROUTES[@]+"${SHIPMANIFEST_ROUTES[@]}"}; do
  _sm_name="${_sm_row%% *}"
  _sm_family="${_sm_row##* }"
  case "$_sm_family" in *a*) AFK_MODULES_SHIPPED+=("$_sm_name") ;; esac
  case "$_sm_family" in *r*) RENDERED_SERVICE_MODULES+=("$_sm_name") ;; esac
done
unset _sm_row _sm_name _sm_family

HOST_ONLY_FOLDERS=(
  "comment-gate"
  "scanners"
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
  local row name route
  for row in ${SHIPMANIFEST_ROUTES[@]+"${SHIPMANIFEST_ROUTES[@]}"}; do
    name="${row%% *}"
    [[ "$name" == "$1" ]] || continue
    route="${row#* }"; route="${route%% *}"
    printf '%s\n' "$route"
    return 0
  done
  printf 'ERROR: %s has no row in SHIPMANIFEST_ROUTES — the router answers only from owner rows; add "%s <service-root> <family>" to the table in bin/lib/slice/shipmanifest.sh.\n' "$1" "$1" >&2
  return 2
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
