
if shopt -u patsub_replacement 2>/dev/null; then :; fi

render_template() {
  local dst="$1" src="$2" out kv name value pat
  [[ -f "$src" ]] || { printf 'ERROR: template not found: %s\n' "$src" >&2; return 1; }
  shift 2
  [[ "$dst" != */* ]] || mkdir -p "${dst%/*}"
  out="$(cat "$src" && printf x)" || { printf 'ERROR: cannot read template: %s\n' "$src" >&2; return 1; }
  out="${out%x}"
  for kv in "$@"; do
    if [[ "$kv" != *=* ]]; then
      printf 'ERROR: render_template needs NAME=VALUE pairs, got: %s\n' "$kv" >&2
      return 2
    fi
    name="${kv%%=*}"
    if [[ ! "$name" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
      printf 'ERROR: render_template placeholder name must be an identifier, got: %s\n' "$name" >&2
      return 2
    fi
    value="${kv#*=}"
    pat="__${name}__"
    out="${out//"$pat"/$value}"
  done
  if [[ "$out" =~ __[A-Z_][A-Z0-9_]*__ ]]; then
    printf 'ERROR: template %s still has an unrendered placeholder: %s\n' "$src" "${BASH_REMATCH[0]}" >&2
    return 3
  fi
  printf '%s' "$out" > "$dst"
}

render_printf_args() {
  local src="$1" line out=""
  [[ -f "$src" ]] || { printf 'ERROR: ghfetch source not found: %s\n' "$src" >&2; return 1; }
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line//\'/\'\\\'\'}"
    out+="      '$line' \\"$'\n'
  done < "$src"
  printf '%s' "$out"
}

render_entrypoint() {
  local tpl_dir
  tpl_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/tpl"
  render_template .sandcastle/entrypoint.sh "$tpl_dir/entrypoint.sh.tpl" "$@" \
    || die "template render failed: .sandcastle/entrypoint.sh (bin/lib/slice/tpl/entrypoint.sh.tpl missing or corrupt?)"
  chmod 0755 .sandcastle/entrypoint.sh
}
