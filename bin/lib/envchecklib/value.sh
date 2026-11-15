normalize_env_value() {
  local v="$1"
  v="${v#"${v%%[![:space:]]*}"}"   # ltrim
  v="${v%"${v##*[![:space:]]}"}"   # rtrim
  if [[ ${#v} -ge 2 ]]; then
    case "$v" in
      '"'*'"') v="${v#\"}"; v="${v%\"}" ;;
      "'"*"'") v="${v#\'}"; v="${v%\'}" ;;
    esac
  fi
  v="${v#"${v%%[![:space:]]*}"}"   # trim what the quotes were hiding
  v="${v%"${v##*[![:space:]]}"}"
  printf '%s' "$v"
}

env_secret_problem() {
  local raw norm
  raw="$(grep -E "^$2=" "$1" 2>/dev/null | tail -n 1 | cut -d= -f2- || true)"
  norm="$(normalize_env_value "$raw")"
  if [[ -z "$norm" ]]; then
    printf 'missing'
  elif [[ "$norm" == PASTE_* ]]; then
    printf 'placeholder'
  elif [[ "$norm" == *[\"\']* ]]; then
    printf 'quoted'
  else
    printf 'ok'
  fi
}

env_declared_names() {
  local envf="$1" line trimmed key
  [[ -f "$envf" ]] || return 0
  while IFS= read -r line; do
    trimmed="${line#"${line%%[![:space:]]*}"}"
    trimmed="${trimmed%"${trimmed##*[![:space:]]}"}"
    [[ -n "$trimmed" && "$trimmed" != \#* && "$trimmed" == *=* ]] || continue
    key="${trimmed%%=*}"
    key="${key%"${key##*[![:space:]]}"}"
    case "$key" in
      [A-Za-z_]*) ;;
      *) continue ;;
    esac
    case "$key" in
      *[!A-Za-z0-9_]*) continue ;;
    esac
    printf '%s\n' "$key"
  done < "$envf"
}

env_forward_empty_names() {
  local envf="$1" name val
  while IFS= read -r name; do
    [[ -n "$name" ]] || continue
    val="$(env_declared_value "$envf" "$name")" || true
    if [[ -z "$val" ]]; then printf '%s\n' "$name"; fi
  done < <(env_declared_names "$envf")
}

env_forward_supplied() {
  local fwd="$1" name="$2" line val
  [[ -f "$fwd" ]] || return 1
  local mode
  mode=$(stat -c %a "$fwd" 2>/dev/null || stat -f %Lp "$fwd" 2>/dev/null) || return 1
  [[ "$mode" == "600" ]] || return 1
  line="$(grep -E "^${name}=" "$fwd" | head -1)"
  [[ -n "$line" ]] || return 1
  val="$(normalize_env_value "${line#*=}")"
  [[ -n "$val" ]]
}

env_declared_value() {
  local envf="$1" k="$2" line trimmed key val found="" result=""
  [[ -f "$envf" ]] || return 1
  while IFS= read -r line; do
    trimmed="${line#"${line%%[![:space:]]*}"}"
    trimmed="${trimmed%"${trimmed##*[![:space:]]}"}"
    [[ -n "$trimmed" && "$trimmed" != \#* && "$trimmed" == *=* ]] || continue
    key="${trimmed%%=*}"
    key="${key%"${key##*[![:space:]]}"}"
    [[ "$key" == "$k" ]] || continue
    result="$(normalize_env_value "${trimmed#*=}")"
    found=1
  done < "$envf"
  [[ -n "$found" ]] || return 1
  printf '%s' "$result"
}

env_var_ref_name() {
  local v="$1" re
  re='^\$\{?[A-Za-z_][A-Za-z0-9_]*\}?$'
  [[ "$v" =~ $re ]] || return 1
  printf '%s' "$v" | sed -E 's/^\$\{?([A-Za-z_][A-Za-z0-9_]*).*/\1/'
}
