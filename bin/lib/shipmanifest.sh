
SHIPMANIFEST_ENTRIES=(
  "bin/afk.sh"
  "bin/tui.sh"
  "bin/lib/launcherlib.sh"
  "bin/lib/advisorstage.sh"
  "bin/lib/secretgate.sh"
  "bin/lib/seamcontract.sh"
  "bin/lib/envcheck.sh"
  "bin/lib/envchecklib/die.sh"
  "bin/lib/envchecklib/value.sh"
  "bin/lib/envchecklib/store.sh"
  "bin/lib/envchecklib/forward.sh"
  "bin/lib/envchecklib/proxygate.sh"
  "bin/lib/envchecklib/agreement.sh"
  "bin/lib/herdrrelease.sh" "bin/lib/repowisepin.sh"
  "bin/lib/imagebuild.sh" "bin/lib/imagebuildlib/build.sh" "bin/lib/imagebuildlib/smoke.sh" "bin/lib/imagebuildlib/pistate.sh" "bin/lib/imagebuildlib/frontend.sh"
  "bin/lib/pimirror.sh" "bin/lib/pimirrorlib/stamp.sh" "bin/lib/pimirrorlib/pkg.sh" "bin/lib/pimirrorlib/drift.sh" "bin/lib/pimirrorlib/refresh.sh"
  "bin/lib/nodedeps.sh"
  "bin/lib/tsname.sh"
  "bin/lib/gitleakspin.sh"
  "bin/lib/afksync.sh"
  "bin/lib/afklog.awk"
  "bin/lib/afkmark.mjs"
  "bin/lib/afkreport.sh" "bin/lib/afkreportlib/banner.sh" "bin/lib/afkreportlib/tracker.sh" "bin/lib/afkreportlib/attribution.sh" "bin/lib/afkreportlib/reconcile.sh" "bin/lib/afkreportlib/staged.sh"
  "bin/lib/afklogrotate.sh"
  "bin/lib/afkrunlog.sh"
)

SHIPMANIFEST_GENERATED=(
  "bin/lib/pimirrorlib/stampvalues.sh"
)

AFK_MODULES_SHIPPED=(
  "afklock.mjs" "afksync.mjs" "afkqueue.mjs" "proxylifecycle.mjs" "proxylifecycle-shared.mjs" "proxylifecycle-derive.mjs"
  "proxylifecycle-store.mjs" "proxylifecycle-config.mjs" "proxylifecycle-validate.mjs" "proxylifecycle-docker.mjs" "proxylifecycle-postmortem.mjs"
  "proxylifecycle-lifecycle.mjs" "proxylifecycle-migrate.mjs" "proxylifecycle-bootstrap.mjs" "proxylifecycle-smoke.mjs" "proxylifecycle-cli.mjs"
  "forwards.mjs" "vmguard.mjs" "vmguard-docker.mjs" "diffcov.mjs" "humanonlymounts.mjs" "humanonlydenial.mjs" "sessionrecord.mjs"
  "watchdogcapture.mjs" "watchdog-sample.mjs" "watchdogproc.mjs" "watchdogtree.mjs" "watchdogevidence.mjs" "watchdogreport.mjs" "afkblame.mjs" "afkparked.mjs" "afkred.mjs" "afkparkrelabel.mjs" "afkparkflow.mjs" "afkepilogue.mjs" "afkgit.mjs" "afkbugbody.mjs" "afkmergebug.mjs" "afkoutcome.mjs" "afkpick.mjs"
)

HOST_ONLY_FOLDERS=(
  "comment-gate"
)

RENDERED_SERVICE_MODULES=(
  "herdr-broker.mjs"
  "herdr-broker-auth.mjs"
  "herdr-broker-connection.mjs"
  "herdr-broker-context.mjs"
  "herdr-broker-inspect.mjs"
  "herdr-broker-listen.mjs"
  "herdr-broker-pause.mjs"
  "herdr-broker-report.mjs"
  "herdr-broker-request.mjs"
  "herdr-broker-resume.mjs"
  "herdr-broker-session-meta.mjs"
  "herdr-broker-upstream.mjs"
  "herdr-broker-watchdog.mjs"
  "herdr-broker-wire.mjs"
  "herdr-ladder-channel.mjs"
  "herdr-ladder-tier.mjs"
  "herdr-ladder-wire.mjs"
  "herdr-ladder.mjs"
  "herdr-working.mjs"
  "pipatch.mjs"
  "tui.mts"
  "tui-setup.mts"
  "tui-attachgate.mts"
  "tui-herdr.mts"
  "tui-tailscale.mts"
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
    proxylifecycle.mjs|proxylifecycle-shared.mjs|proxylifecycle-derive.mjs|proxylifecycle-store.mjs|proxylifecycle-config.mjs|proxylifecycle-validate.mjs|proxylifecycle-docker.mjs|proxylifecycle-postmortem.mjs|proxylifecycle-lifecycle.mjs|proxylifecycle-migrate.mjs|proxylifecycle-bootstrap.mjs|proxylifecycle-smoke.mjs|proxylifecycle-cli.mjs|forwards.mjs) printf 'credential-proxy\n' ;;
    afkqueue.mjs|afksync.mjs|afklock.mjs|diffcov.mjs|humanonlymounts.mjs|humanonlydenial.mjs|sessionrecord.mjs|watchdogcapture.mjs|watchdog-sample.mjs|watchdogproc.mjs|watchdogtree.mjs|watchdogevidence.mjs|watchdogreport.mjs|afkblame.mjs|afkparked.mjs|afkred.mjs|afkparkrelabel.mjs|afkparkflow.mjs|afkepilogue.mjs|afkgit.mjs|afkbugbody.mjs|afkmergebug.mjs|afkoutcome.mjs|afkpick.mjs) printf 'afk-run\n' ;;
    herdr-*.mjs) printf 'herdr\n' ;;
    tui.mts|tui-*.mts|pipatch.mjs) printf 'tui-run\n' ;;
    vmguard*.mjs) printf 'vmguard\n' ;;
    *) printf '.sandcastle\n' ;;
  esac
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

shipmanifest_ship_generated() {
  local SRC_DIR="$1" dest="bin/lib/pimirrorlib/stampvalues.sh" values
  [[ "$SRC_DIR/lib/pimirrorlib" -ef "${dest%/*}" ]] && return 0
  values="$(bash -c 'source "$1/lib/pimirror.sh" && pimirror_stamp_values_print' _ "$SRC_DIR")" \
    || { printf 'ERROR: could not derive the render stamps from %s/lib/tpl — re-pull (git pull) or re-clone, then re-run bin/init-repo.sh.\n' "$SRC_DIR" >&2; return 1; }
  printf '%s\n' "$values" > "$dest.tmp" && mv -f "$dest.tmp" "$dest" || { rm -f "$dest.tmp"; return 1; }
}

shipmanifest_present() {
  local f
  for f in ${SHIPMANIFEST_ENTRIES[@]+"${SHIPMANIFEST_ENTRIES[@]}"} "${SHIPMANIFEST_GENERATED[@]}"; do
    if [[ -f $f ]]; then return 0; fi
  done
  return 1
}

shipmanifest_verify() {
  local f
  for f in ${SHIPMANIFEST_ENTRIES[@]+"${SHIPMANIFEST_ENTRIES[@]}"} "${SHIPMANIFEST_GENERATED[@]}"; do
    [[ -f $f ]] || die "provisioning incomplete: $f missing after the run (bug in bin/init-repo.sh — please report)."
  done
}

shipmanifest_remove_entry() {
  if [[ ! -f $1 ]]; then return 1; fi
  rm -f "$1"
  case "$1" in
    bin/afk.sh|bin/tui.sh) info "removed $1 (launcher — bin/init-repo.sh itself is kept)" ;;
    *)                     info "removed $1 (launcher helper shipped by the installer)" ;;
  esac
}

shipmanifest_remove() {
  local f
  for f in ${SHIPMANIFEST_ENTRIES[@]+"${SHIPMANIFEST_ENTRIES[@]}"} "${SHIPMANIFEST_GENERATED[@]}"; do
    shipmanifest_remove_entry "$f" || true
  done
  for f in ${SHIPMANIFEST_ENTRIES[@]+"${SHIPMANIFEST_ENTRIES[@]}"} "${SHIPMANIFEST_GENERATED[@]}"; do
    case "$f" in
      bin/lib/*/*) rmdir "${f%/*}" 2>/dev/null || true ;;
    esac
  done
  rmdir bin/lib 2>/dev/null || true
}
