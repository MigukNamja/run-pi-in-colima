source "${BASH_SOURCE[0]%/*}/die.sh"
source "${BASH_SOURCE[0]%/*}/providerdoc.sh"
source "${BASH_SOURCE[0]%/*}/value.sh"
env_proxy_store_dir() {
  printf '%s\n' "${RPI_PROXY_STORE_DIR:-$HOME/.sandcastle-secrets}"
}

env_proxy_store_live() {
  [[ -f "$(env_proxy_store_dir)/providers.json" ]]
}

env_proxy_store_has_keys() {
  local k
  [[ -f "$(env_proxy_store_dir)/provider-keys.env" ]] || return 1
  for k in "$@"; do
    grep -q "^${k}=." "$(env_proxy_store_dir)/provider-keys.env" || return 1
  done
}

env_store_provider_key_names() {
  command -v node >/dev/null 2>&1 || return 1
  [[ -f "$1" ]] || return 1
  providerdoc_load "$1" || return 1
  local e
  for e in ${PD_ENVS[@]+"${PD_ENVS[@]}"}; do
    [[ "$e" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] && printf '%s\n' "$e"
  done
  return 0
}

env_check_permissions() {
  if [[ ! -f "$1" ]]; then
    env_die "$1 missing — the credential-proxy store at $(env_proxy_store_dir) is the one credential source; bin/bootstrap-store.sh writes the store (0600, outside the repo), then re-run."
  fi
  local mode
  mode="$(stat -c '%a' "$1" 2>/dev/null || stat -f '%Lp' "$1" 2>/dev/null)" \
    || env_die "cannot stat $1 — refusing."
  [[ "$mode" == 600 ]] \
    || env_die "$1 is not 0600 — chmod 600 $1, then re-run. (The file holds real keys; only you may read it.)"
}

env_require_key() {
  local problem
  problem="$(env_secret_problem "$1" "$2")"
  case "$problem" in
    ok)          return 0 ;;
    missing)     env_die "$2 is missing from $1 — edit $1 (0600, gitignored) and paste the real key after $2= unquoted (quoted/padded placeholders like KEY=\"PASTE_…\" are caught too), then re-run." ;;
    placeholder) env_die "$2 in $1 is a placeholder — replace it with the real key after $2= unquoted (quoted/padded placeholders like KEY=\"PASTE_…\" are caught too), then re-run." ;;
    quoted)      env_die "$2 in $1 still carries a quote character after quote stripping — an unbalanced quote is left in the value verbatim and reaches the API as part of the key. Paste the real key after $2= unquoted, then re-run." ;;
    *)           env_die "key gate: unknown classification '$problem' for $2 in $1 — refusing." ;;
  esac
}
