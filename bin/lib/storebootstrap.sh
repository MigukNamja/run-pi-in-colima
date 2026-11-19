STOREBOOTSTRAP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$STOREBOOTSTRAP_DIR/envcheck.sh" || return 1

sb_info() { printf '%s\n' "==> $*"; }
sb_die() { printf '%s\n' "ERROR: $*" >&2; exit 1; }

sb_usage() {
  printf '%s\n' "usage: bin/bootstrap-store.sh [--rederive]" >&2
}

sb_prompt_secret() {
  local prompt="$1" varname="$2" required="$3" value="" rc=0
  set +x
  while :; do
    printf '%s' "$prompt"
    value=""
    read -rs value || rc=$?
    if [[ $rc -ne 0 && -z "$value" ]]; then
      printf '\n'
      if [[ "$required" == "required" ]]; then
        sb_die "input ended before a required value was supplied — re-run bin/bootstrap-store.sh; each prompt reads exactly one line."
      fi
      break
    fi
    rc=0
    printf '\n'
    if [[ -n "$value" ]]; then
      break
    fi
    if [[ "$required" == "required" ]]; then
      printf '%s\n' "  a value is required — input is hidden; paste the value and press Enter (Ctrl-C aborts)." >&2
      continue
    fi
    break
  done
  printf -v "$varname" '%s' "$value"
}

sb_write_forwards() {
  local file="$1" forwards_mjs="$2" vocab="" line="" name="" bad="" ok_lines=""
  vocab="$(env_forwardable_names "$forwards_mjs")" || sb_die "could not read the forwardable vocabulary from $forwards_mjs — node and the provisioned module are required."
  while IFS= read -r line; do
    [[ -n "$line" ]] || continue
    name="${line%%=*}"
    if [[ " $vocab " != *" $name "* ]]; then
      bad+="${bad:+, }$name"
    else
      ok_lines+="${line}"$'\n'
    fi
  done <<< "$SB_FORWARD_LINES"
  if [[ -n "$bad" ]]; then
    sb_die "refusing to write $file: ${bad} not on the forwardable vocabulary (${vocab}) — provider keys belong in provider-keys.env (the per-run sidecar alone holds them); any other name needs a deliberate FORWARDABLE_NAMES change in .sandcastle/forwards.mjs."
  fi
  mkdir -p -m 700 "$(dirname "$file")"
  chmod 700 "$(dirname "$file")"
  umask 077
  printf '%s' "$ok_lines" > "$file"
  chmod 600 "$file"
}

SB_BOOT_REDERIVE="" SB_BOOT_HELP="" SB_BOOT_KEYS=""

sb_bootstrap_args() {
  SB_BOOT_REDERIVE=""; SB_BOOT_HELP=""
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --rederive) SB_BOOT_REDERIVE="1" ;;
      -h|--help)
        printf '%s\n' "usage: bin/bootstrap-store.sh [--rederive]"
        SB_BOOT_HELP="1"
        return 0
        ;;
      *) sb_usage; sb_die "unknown argument: $1" ;;
    esac
    shift
  done
}

sb_bootstrap_guards() {
  local repo_root="$1" models lifecycle forwards_mjs
  set +x
  command -v node >/dev/null 2>&1 || sb_die "node is required on PATH — run bin/bootstrap-store.sh from the host terminal (not inside a sandbox)."
  models="$repo_root/.sandcastle/models.json"
  lifecycle="$repo_root/.sandcastle/proxylifecycle/proxylifecycle.mjs"
  forwards_mjs="$repo_root/.sandcastle/forwards.mjs"
  [[ -f "$models" ]] || sb_die "$models not found — models.json is generated at provision time; run bin/init-repo.sh once, then re-run bin/bootstrap-store.sh."
  [[ -f "$lifecycle" ]] || sb_die "$lifecycle not found — run bin/init-repo.sh to provision, then re-run."
  [[ -f "$forwards_mjs" ]] || sb_die "$forwards_mjs not found — run bin/init-repo.sh to provision, then re-run."
}

sb_bootstrap_collect_keys() {
  local lifecycle="$1" models="$2" store_dir="$3" rederive="$4"
  local required keyname SB_VALUE
  SB_BOOT_KEYS=""
  required="$(node "$lifecycle" bootstrap --models "$models" --store-dir "$store_dir" ${rederive:+--rederive} --print-required-keys)" \
    || sb_die "bootstrap refused before any secret was collected — the refusal above names the remedy."
  for keyname in $required; do
    sb_prompt_secret "$keyname: " SB_VALUE required
    SB_BOOT_KEYS+="${keyname}=${SB_VALUE}"$'\n'
  done
}

sb_bootstrap_sidecar() {
  local store_dir="$1" forwards_mjs="$2"
  local SB_GH_TOKEN SB_TAILSCALE_AUTHKEY SB_OBSIDIAN_API_KEY
  local lines=""
  sb_prompt_secret "GH_TOKEN (required — the sandbox git/API credential): " SB_GH_TOKEN required
  sb_prompt_secret "TAILSCALE_AUTHKEY (optional — Enter to skip): " SB_TAILSCALE_AUTHKEY optional
  sb_prompt_secret "OBSIDIAN_API_KEY (optional — Enter to skip): " SB_OBSIDIAN_API_KEY optional
  lines+="GH_TOKEN=${SB_GH_TOKEN}"$'\n'
  [[ -n "$SB_TAILSCALE_AUTHKEY" ]] && lines+="TAILSCALE_AUTHKEY=${SB_TAILSCALE_AUTHKEY}"$'\n'
  [[ -n "$SB_OBSIDIAN_API_KEY" ]] && lines+="OBSIDIAN_API_KEY=${SB_OBSIDIAN_API_KEY}"$'\n'
  SB_FORWARD_LINES="$lines"
  sb_write_forwards "$store_dir/forwards.env" "$forwards_mjs"
}

sb_bootstrap_main() {
  local repo_root="$1"
  shift
  sb_bootstrap_args "$@"
  if [[ -n "$SB_BOOT_HELP" ]]; then return 0; fi
  sb_bootstrap_guards "$repo_root"
  local models="$repo_root/.sandcastle/models.json"
  local lifecycle="$repo_root/.sandcastle/proxylifecycle/proxylifecycle.mjs"
  local forwards_mjs="$repo_root/.sandcastle/forwards.mjs"
  local store_dir store_file
  store_dir="$(env_proxy_store_dir)"
  store_file="$store_dir/providers.json"
  sb_bootstrap_collect_keys "$lifecycle" "$models" "$store_dir" "${SB_BOOT_REDERIVE:-}"
  sb_bootstrap_sidecar "$store_dir" "$forwards_mjs"
  if [[ -n "${SB_BOOT_REDERIVE:-}" ]]; then
    sb_info "re-deriving the store at $store_dir from $models (existing providers.json and provider-keys.env are replaced)"
  fi
  printf '%s' "$SB_BOOT_KEYS" | node "$lifecycle" bootstrap --models "$models" --store-dir "$store_dir" ${SB_BOOT_REDERIVE:+--rederive} \
    || sb_die "bootstrap failed — the refusal above names the remedy."
  node "$lifecycle" check --store-dir "$store_dir" || sb_die "the freshly written store failed its validation — the check output above names the problem."
  node "$lifecycle" check-forwards --store-dir "$store_dir" || sb_die "the freshly written forwards.env failed its validation — the refusal above names the problem."
  sb_info "credential-proxy store ready at $store_dir — providers.json, provider-keys.env, forwards.env (0600, dir 0700), all outside the repo."
  sb_info "next step: bin/tui.sh"
}
