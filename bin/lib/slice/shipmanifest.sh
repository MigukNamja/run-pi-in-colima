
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

[ -r "$SHIPMANIFEST_DIR/shipmanifest-routes.tsv" ] || { printf 'ERROR: %s — the routes table the shipped-set owner reads is missing or unreadable\n' "$SHIPMANIFEST_DIR/shipmanifest-routes.tsv" >&2; return 1; }
SHIPMANIFEST_ROUTES=()
while IFS=$'\t' read -r _sm_mod _sm_root _sm_family _sm_group || [ -n "$_sm_mod" ]; do
  [ -n "$_sm_mod" ] || continue
  SHIPMANIFEST_ROUTES+=("$_sm_mod $_sm_root $_sm_family")
done < "$SHIPMANIFEST_DIR/shipmanifest-routes.tsv"
unset _sm_mod _sm_root _sm_family _sm_group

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
  printf 'ERROR: %s has no row in the routes table — the router answers only from owner rows; add "%s <service-root> <family> <group>" to bin/lib/slice/shipmanifest-routes.tsv.\n' "$1" "$1" >&2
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
