repowise_pin() {
  local src="${BASH_SOURCE[0]}" dir tpl line found="" n=0
  local re='^ARG RW_VERSION=([0-9]+\.[0-9]+\.[0-9]+)$'
  dir="${src%/*}"
  [[ "$dir" == "$src" ]] && dir=.
  tpl="${REPOWISE_PIN_TPL:-$(cd "$dir" && pwd)/slice/tpl/Dockerfile.afk.tpl}"
  [[ -r "$tpl" ]] || { printf 'repowise_pin: cannot read %s\n' "$tpl" >&2; return 1; }
  while IFS= read -r line || [[ -n "$line" ]]; do
    if [[ "$line" == "ARG RW_VERSION="* ]]; then
      n=$((n + 1))
      found="$line"
    fi
  done <"$tpl"
  case "$n" in
    1) ;;
    0) printf 'repowise_pin: no "ARG RW_VERSION=" line in %s\n' "$tpl" >&2; return 1 ;;
    *) printf 'repowise_pin: %s "ARG RW_VERSION=" lines in %s, expected exactly one\n' "$n" "$tpl" >&2; return 1 ;;
  esac
  [[ "$found" =~ $re ]] || { printf 'repowise_pin: malformed pin line in %s: %s\n' "$tpl" "$found" >&2; return 1; }
  printf '%s\n' "${BASH_REMATCH[1]}"
}

repowise_install_hint() {
  local v
  v="$(repowise_pin 2>/dev/null)" || {
    printf '%s\n' "uv tool install repowise (the pinned version is the ARG RW_VERSION line of bin/lib/slice/tpl/Dockerfile.afk.tpl, which could not be read)"
    return 0
  }
  printf 'uv tool install repowise==%s\n' "$v"
}
