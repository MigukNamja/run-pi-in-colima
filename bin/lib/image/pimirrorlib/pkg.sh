pimirror_semver_ok() {
  [[ "$1" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$ ]] || return 1
  [[ "$1" != 0.0.0-* ]]
}

pimirror_pkg_version() {
  local pkg="$1"
  local mf="${HOME%/}/.pi/agent/npm/node_modules/$pkg/package.json"
  [[ -f "$mf" ]] || return 0
  sed -nE 's/.*"version"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' "$mf" | head -n 1
  return 0
}

pimirror_cli_version() {
  local raw v=""
  raw="$(pi --version 2>/dev/null | head -n 1 || true)"
  if [[ -n "$raw" ]]; then
    v="$(printf '%s\n' "$raw" | sed -nE 's/^v?([0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.-]+)?).*/\1/p' | head -n 1)"
  fi
  if [[ -n "$v" ]] && pimirror_semver_ok "$v"; then
    printf '%s\n' "$v"
  fi
  return 0
}

pimirror_cli_pkg() {
  local v
  v="$(pimirror_cli_version)"
  if [[ -n "$v" ]]; then
    printf '@earendil-works/pi-coding-agent@%s\n' "$v"
  else
    printf 'pimirror: pi CLI version not detectable on this host — rendering bare (image floats to latest)\n' >&2
    printf '@earendil-works/pi-coding-agent\n'
  fi
}

pimirror_strip_version() {
  printf '%s\n' "$1" | sed -E 's/@[0-9][0-9A-Za-z.+-]*$//'
}

pimirror_decorate_list() {
  local list="$1" out="" w bare name v
  for w in $list; do
    if [[ "$w" != '"'* ]]; then
      printf 'pimirror: unexpected package token in install line (not quoted): %s\n' "$w" >&2
      return 1
    fi
    bare="${w%\"}"
    bare="${bare#\"}"
    if [[ -z "$bare" ]]; then
      out="$out\"\" "
      continue
    fi
    if [[ ! "$bare" =~ ^[@A-Za-z0-9/._-]+$ ]]; then
      printf 'pimirror: unexpected package token in install line: %s\n' "$w" >&2
      return 1
    fi
    name="$(pimirror_strip_version "$bare")"
    v="$(pimirror_pkg_version "$name")"
    if [[ -n "$v" ]] && pimirror_semver_ok "$v"; then
      out="$out\"${name}@${v}\" "
    else
      out="$out\"${name}\" "
      printf 'pimirror: %s not pinned (host install missing or non-semver version%s) — floating\n' "$name" "${v:+" (host: $v)"}" >&2
    fi
  done
  printf '%s\n' "$out"
}
