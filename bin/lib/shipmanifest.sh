
SHIPMANIFEST_ENTRIES=(
  "bin/afk.sh"
  "bin/tui.sh"
  "bin/lib/launcherlib.sh"
  "bin/lib/envcheck.sh"
  "bin/lib/herdrrelease.sh"
  "bin/lib/imagebuild.sh"
  "bin/lib/pimirror.sh"
  "bin/lib/nodedeps.sh"
  "bin/lib/tsname.sh"
  "bin/lib/afksync.sh"
  "bin/lib/afklog.awk"
  "bin/lib/afkmark.mjs"
  "bin/lib/afkreport.sh"
  "bin/lib/afklogrotate.sh"
  "bin/lib/afkrunlog.sh"
)

AFK_MODULES_SHIPPED=(
  "afklock.mjs"
  "afksync.mjs"
  "afkqueue.mjs"
  "proxylifecycle.mjs"
  "forwards.mjs"
)

RENDERED_SERVICE_MODULES=(
  "herdr-broker.mjs"
  "herdr-ladder.mjs"
  "herdr-working.mjs"
  "tui.mts"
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

shipmanifest_service_source() {
  case "$1" in
    proxylifecycle.mjs|forwards.mjs) printf 'credential-proxy\n' ;;
    afkqueue.mjs|afksync.mjs|afklock.mjs) printf 'afk-run\n' ;;
    herdr-*.mjs) printf 'herdr\n' ;;
    tui.mts) printf 'tui-run\n' ;;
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
  mkdir -p bin/lib
  for f in ${SHIPMANIFEST_ENTRIES[@]+"${SHIPMANIFEST_ENTRIES[@]}"}; do
    case "$f" in
      bin/lib/*) : ;;
      *) continue ;;
    esac
    [[ "$SRC_DIR/${f#bin/}" -ef "$f" ]] || cp "$SRC_DIR/${f#bin/}" "$f"
  done
}

shipmanifest_present() {
  local f
  for f in ${SHIPMANIFEST_ENTRIES[@]+"${SHIPMANIFEST_ENTRIES[@]}"}; do
    if [[ -f $f ]]; then return 0; fi
  done
  return 1
}

shipmanifest_verify() {
  local f
  for f in ${SHIPMANIFEST_ENTRIES[@]+"${SHIPMANIFEST_ENTRIES[@]}"}; do
    if [[ ! -f $f ]]; then
      die "provisioning incomplete: $f missing after the run (bug in bin/init-repo.sh — please report)."
    fi
  done
}

shipmanifest_remove() {
  local f
  for f in ${SHIPMANIFEST_ENTRIES[@]+"${SHIPMANIFEST_ENTRIES[@]}"}; do
    if [[ -f $f ]]; then
      rm -f "$f"
      case "$f" in
        bin/afk.sh|bin/tui.sh) info "removed $f (launcher — bin/init-repo.sh itself is kept)" ;;
        *)                     info "removed $f (launcher helper shipped by the installer)" ;;
      esac
    fi
  done
  rmdir bin/lib 2>/dev/null || true
}
