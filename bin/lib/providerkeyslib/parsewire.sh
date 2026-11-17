pk_parse_wire_load() {
  local rc=0
  providerdoc_load "$1" || rc=$?
  case "$rc" in
    0) return 0 ;;
    2) printf 'providerkeys: cannot parse %s as JSON\n' "$1" >&2 ;;
    *) printf 'providerkeys: no providers object in %s\n' "$1" >&2 ;;
  esac
  return 3
}

pk_parse_wire_models() {
  local j
  for j in "${!PD_MODEL_IDS[@]}"; do
    [[ "${PD_MODEL_OWNERS[$j]}" == "$1" ]] && printf '%s\t%s\0' "$1" "${PD_MODEL_IDS[$j]}"
  done
  return 0
}

pk_parse_wire_record() {
  local name="$1" mw="$2" found="" i
  for i in "${!PD_NAMES[@]}"; do
    [[ "${PD_NAMES[$i]}" == "$name" ]] && { found="$i"; break; }
  done
  if [[ -z "$found" || "${PD_KINDS[$found]}" == "n" ]]; then
    printf '%s\0n\0\0' "$name"
    return 0
  fi
  [[ -z "$mw" ]] || pk_parse_wire_models "$name" >> "$mw"
  case "${PD_KINDS[$found]}" in
    a) printf '%s\0a\0\0' "$name" ;;
    o) printf '%s\0o\0\0' "$name" ;;
    *) printf '%s\0y\0%s\0' "$name" "${PD_CREDS[$found]}" ;;
  esac
}

pk_parse_wire() {
  local sel name
  pk_parse_wire_load "$1" || return 3
  read -r -a sel <<< "$2"
  if [[ "${#sel[@]}" -eq 0 ]]; then
    sel=(${PD_NAMES[@]+"${PD_NAMES[@]}"})
  fi
  if [[ -n "$3" ]]; then
    : > "$3"
  fi
  for name in ${sel[@]+"${sel[@]}"}; do
    pk_parse_wire_record "$name" "$3"
  done
}
