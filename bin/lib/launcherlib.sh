
launcher_die() { printf '%s\n' "ERROR: $*" >&2; exit 1; }

source bin/lib/envcheck.sh 2>/dev/null \
  || launcher_die "bin/lib/envcheck.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)."
source bin/lib/nodedeps.sh 2>/dev/null \
  || launcher_die "bin/lib/nodedeps.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)."
source bin/lib/tsname.sh 2>/dev/null \
  || launcher_die "bin/lib/tsname.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)."
source bin/lib/imagebuild.sh 2>/dev/null \
  || launcher_die "bin/lib/imagebuild.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)."
source bin/lib/pimirror.sh 2>/dev/null \
  || launcher_die "bin/lib/pimirror.sh missing — re-run bin/init-repo.sh (the installer ships it next to the launchers)."

launcher_spec_verify() {
  local tok
  for tok in $1; do
    case "$tok" in
      attach|sep|help|probe|model) ;;
      *) launcher_die "launcher_parse_args: unknown SPEC token '$tok' — fix the launcher (bin/lib/launcherlib.sh knows attach, sep, help, probe, model)." ;;
    esac
  done
}

launcher_arg_preflight() { if [[ " $1 " == *" probe "* ]]; then PROBE=1; else ARGS+=("$2"); fi; }

launcher_arg_attach() {
  if [[ " $1 " == *" attach "* ]]; then ATTACH=1; else ARGS+=("$2"); fi
}

launcher_arg_named() {
  NAME_GIVEN=1
  if [[ $# -lt 2 || "$2" == --* ]]; then
    launcher_die "--name requires a value — pass the label as the next argument (e.g. --name work) or use --name=<label>."
  fi
  NAME_RAW="$2"
  ARG_CONSUMED=2
}

launcher_arg_separator() {
  if [[ " $1 " == *" sep "* ]]; then
    shift 2
    ARGS+=("$@")
    ARG_CONSUMED=$(( $# + 1 ))
  else
    ARGS+=("$2")
  fi
}

launcher_arg_help() {
  if [[ " $1 " == *" help "* ]]; then
    awk 'NR==1{next} /^#/{sub(/^# ?/,"");print;next}{exit}' "$0"
    exit 0
  fi
  ARGS+=("$2")
}

launcher_parse_args() {
  local spec="$1"
  shift
  launcher_spec_verify "$spec"
  REBUILD=0; ATTACH=0; PROBE=0; NAME_GIVEN=0; NAME_RAW=""; ARGS=()
  while [[ $# -gt 0 ]]; do
    ARG_CONSUMED=1
    case "$1" in
      --rebuild) REBUILD=1 ;;
      --preflight) launcher_arg_preflight "$spec" "$1" ;;
      --attach) launcher_arg_attach "$spec" "$1" ;;
      --name) launcher_arg_named "$@" ;;
      --name=*) NAME_GIVEN=1; NAME_RAW="${1#--name=}" ;;
      --) launcher_arg_separator "$spec" "$@" ;;
      -h|--help) launcher_arg_help "$spec" "$1" ;;
      *) tsname_arg_model "$spec" "$@" ;;
    esac
    shift "$ARG_CONSUMED"
  done
  tsname_model_verify "$spec" launcher_die "the AFK model must be <provider>/<model-id>:<thinking> — pass --model or set AFK_MODEL, then re-run (e.g. anthropic/claude-sonnet-5-5:medium; thinking: off, minimal, low, medium, high, xhigh or max)."
}

launcher_stage_name() {
  local mode="$1"
  [[ $NAME_GIVEN -eq 1 ]] || return 0
  if [[ $ATTACH -eq 1 ]]; then
    launcher_die "--name cannot combine with --attach — the tailnet name is minted at container creation. Re-run without --name to attach to the live sandbox as-is, or without --attach to launch a fresh sandbox under the name."
  fi
  TS_LABEL="$(tsname_sanitize "$NAME_RAW")" \
    || launcher_die "--name \"$NAME_RAW\" sanitizes to an empty tailnet label — pass 1-4 letters/digits (separators map to hyphens), e.g. work or orch."
  case "$mode" in
    join)  printf '%s\n' "==> Tailnet name label: $TS_LABEL (node joins as pi-tui-$TS_LABEL-<container id>)" ;;
    inert) printf '%s\n' "==> Tailnet name label: $TS_LABEL (inert: the AFK image ships no tailscale binaries)" ;;
    *) launcher_die "launcher_stage_name: unknown label mode '$mode' — fix the launcher (bin/lib/launcherlib.sh knows join, inert)." ;;
  esac
  export TUI_NAME="$TS_LABEL"
}

launcher_lock_worktrees() {
  local common d
  common="$(git rev-parse --git-common-dir 2>/dev/null)" || return 0
  for d in "$common"/worktrees/*/; do
    [[ -d "$d" ]] || continue
    if grep -q '/\.sandcastle/worktrees/' "${d}gitdir" 2>/dev/null; then
      if grep -q '^auto-locked' "${d}locked" 2>/dev/null; then rm -f "${d}locked"; fi
    elif [[ ! -e "${d}locked" ]]; then
      printf '%s\n' "auto-locked by the launcher (#997): never prune" > "${d}locked"
    fi
  done
  return 0
}

launcher_preflight() {
  launcher_lock_worktrees
  ENVF=.sandcastle/.env MODELS=.sandcastle/models.json
  local PROXY_STORE_DIR
  PROXY_STORE_DIR="$(env_proxy_store_dir)"
  local FWD="$PROXY_STORE_DIR/forwards.env"
  command -v docker >/dev/null 2>&1 || launcher_die "docker CLI not found — is colima installed? (brew install colima docker && colima start)"
  docker info >/dev/null 2>&1 || launcher_die "docker daemon unreachable — is colima running? (colima start)"
  nd_require_host_platform node_modules "$(node -p 'process.platform + "-" + process.arch' 2>/dev/null || echo unknown)" "bin/${BASH_SOURCE[1]##*/}"
  if [[ ! -f "$PROXY_STORE_DIR/providers.json" ]]; then
    launcher_die "no credential-proxy store at $PROXY_STORE_DIR — the store is the one credential source. Fresh host: run bin/bootstrap-store.sh (it prompts for the keys and writes the store, 0600, outside the repo). Host with an old .sandcastle/.env: run bin/migrate-proxy-stage1.sh. Then re-run."
  fi
  node .sandcastle/proxylifecycle/proxylifecycle.mjs check --store-dir "$PROXY_STORE_DIR" \
    || launcher_die "credential-proxy store invalid at $PROXY_STORE_DIR — re-run bin/migrate-proxy-stage1.sh (it repairs or rebuilds the store)"
  if [[ -f "$ENVF" ]]; then
    env_check_permissions "$ENVF"
  fi
  local PROVIDER_KEYS
  PROVIDER_KEYS="$(env_store_provider_key_names "$PROXY_STORE_DIR/providers.json")" \
    || launcher_die "cannot read the provider key names from $PROXY_STORE_DIR/providers.json — re-run bin/migrate-proxy-stage1.sh (it validates or rebuilds the store), then re-run."
  env_refuse_proxy_provider_env_entries "$ENVF" "$MODELS" $PROVIDER_KEYS
  env_refuse_proxy_valued_nonprovider_entries "$ENVF" "$FWD" $PROVIDER_KEYS
  env_refuse_proxy_provider_forward_entries "$FWD" $PROVIDER_KEYS
  env_require_forward "$FWD" GH_TOKEN
  env_check_forward_names "$ENVF" "$FWD"
  env_assert_key_agreement "$MODELS"
}

env_require_launch_credential() {
  local envf="$1"; shift
  local store_dir="${RPI_PROXY_STORE_DIR:-$HOME/.sandcastle-secrets}"
  if [[ -f "$store_dir/providers.json" ]]; then
    env_require_forward "$store_dir/forwards.env" "$@"
  else
    env_require_key "$envf" "$@"
  fi
}

LAUNCHER_IMG_HASHF="" LAUNCHER_IMG_PISTATE="" LAUNCHER_IMG_STAMP="" LAUNCHER_IMG_REFRESH="" LAUNCHER_IMG_LABEL="" LAUNCHER_IMG_NOTE=""

launcher_image_kind_config() {
  local kind="$1" df="$2"
  case "$kind" in
    tui) LAUNCHER_IMG_HASHF=.sandcastle/.image-build-hash     LAUNCHER_IMG_PISTATE=.sandcastle/.pi-state     LAUNCHER_IMG_STAMP="$PIMIRROR_TPL_SHA_DOCKERFILE"     LAUNCHER_IMG_REFRESH=full LAUNCHER_IMG_LABEL=interactive LAUNCHER_IMG_NOTE="Host pi versions drifted from $df — re-pinned; image rebuilds this launch." ;;
    afk) LAUNCHER_IMG_HASHF=.sandcastle/.image-build-hash-afk LAUNCHER_IMG_PISTATE=.sandcastle/.pi-state-afk LAUNCHER_IMG_STAMP="$PIMIRROR_TPL_SHA_DOCKERFILE_AFK" LAUNCHER_IMG_REFRESH=cli  LAUNCHER_IMG_LABEL=AFK         LAUNCHER_IMG_NOTE="Host pi CLI drifted from $df — re-pinned; image rebuilds this launch." ;;
    *) launcher_die "launcher_ensure_image: unknown image kind '$kind' — fix the launcher (bin/lib/launcherlib.sh knows tui, afk)." ;;
  esac
}

launcher_image_inputs_verify() {
  local runner="$1" df="$2" epi="$3" models="$4" label="$5"
  [[ -f $runner ]] || launcher_die "$runner missing — run bin/init-repo.sh to provision."
  [[ -f $df && -f $epi ]] || launcher_die "$label image inputs missing ($df / $epi) — run bin/init-repo.sh to provision."
  [[ -f $models ]] || launcher_die "$models missing — run bin/init-repo.sh to provision (it copies your host ~/.pi/agent/models.json into the repo)."
  pimirror_stamp_ok "$df" "$LAUNCHER_IMG_STAMP" \
    || launcher_die "$df was rendered from an older template — run bin/init-repo.sh to re-render, then relaunch."
}

launcher_refuse_absent_base() {
  local df="$1" base
  base="$(sed -n 's/^FROM[[:space:]]\{1,\}\([^[:space:]]\{1,\}\).*/\1/p' "$df" | head -n 1)"
  [[ -z $base ]] || docker image inspect "$base" >/dev/null 2>&1 \
    || launcher_die "base image $base (FROM in $df) is absent locally and the run never pulls — pull it by hand first: docker pull $base"
}

AFK_DEPS_LABEL="afk.lockfile-sha256"
AFK_DEPS_MARKER="/opt/afk-deps/lockfile-sha256"

launcher_deps_check() {
  local img="$1" h label baked
  [[ -f package-lock.json ]] || return 0
  docker image inspect "$img" >/dev/null 2>&1 || return 0
  h="$(image_hash_compute package-lock.json)" || exit 1
  label="$(docker image inspect --format "{{index .Config.Labels \"$AFK_DEPS_LABEL\"}}" "$img" 2>/dev/null || true)"
  [[ "$label" == "$h" ]] && return 0
  baked="$(docker run --pull=never --rm --entrypoint /bin/cat "$img" "$AFK_DEPS_MARKER" 2>/dev/null | tr -d '[:space:]' || true)"
  if [[ "$baked" == "$h" ]]; then
    frontend_label_stamp "$img" "$baked" "$AFK_DEPS_LABEL" || exit 1
    return 0
  fi
  launcher_die "the image's baked dependencies do not match package-lock.json — rebuild the image: bin/afk.sh --rebuild"
}

launcher_ensure_image() {
  local runner="$1" df="$2" kind="$3"
  local epi=.sandcastle/entrypoint.sh models=.sandcastle/models.json
  local hashf pistate pm_st
  launcher_image_kind_config "$kind" "$df"
  launcher_image_inputs_verify "$runner" "$df" "$epi" "$models" "$LAUNCHER_IMG_LABEL"
  pm_st="$(pimirror_refresh "$df" "$LAUNCHER_IMG_REFRESH")" || launcher_die "pimirror_refresh failed on $df (unexpected Dockerfile shape?) — run bin/init-repo.sh to re-render."
  if [[ "$pm_st" == changed ]]; then
    printf '%s\n' "==> $LAUNCHER_IMG_NOTE"
  fi
  IMG="$(image_tag_from_runner "$runner")"
  [[ -n $IMG ]] || launcher_die "no sandbox imageName in $runner — re-run bin/init-repo.sh (the launcher builds exactly the tag the runner uses)."
  hashf="$LAUNCHER_IMG_HASHF" pistate="$LAUNCHER_IMG_PISTATE"
  if [[ "$kind" == afk ]]; then
    launcher_refuse_absent_base "$df"
    [[ $REBUILD -eq 1 ]] || launcher_deps_check "$IMG"
    IMAGE_NO_BUILD=$((1 - REBUILD)) IMAGE_SMOKE=image_smoke_afk image_ensure "$IMG" "$df" "$epi" "$hashf" "$pistate" "$REBUILD"
    launcher_deps_check "$IMG"
    if [[ -f "$FRONTEND_LOCKFILE" ]]; then
      IMAGE_SMOKE=image_smoke_afk frontend_tree_ensure "$IMG" "$df"
    fi
  else
    image_ensure "$IMG" "$df" "$epi" "$hashf" "$pistate" "$REBUILD" ""
  fi
}
