STEP_REGISTRY="$VL_DIR/verifylocallib/steps.tsv"
STEPS=()
declare -A STEP_FUNC=()
declare -A STEP_CLASS=()
declare -A STEP_HINT=()

step_row_fields() {
  local field
  for field in "$@"; do [ -n "$field" ] || return 1; done
  return 0
}

step_registry_load() {
  local line name class func hint
  [ -r "$STEP_REGISTRY" ] || { printf 'verify-local: %s is missing or unreadable\n' "$STEP_REGISTRY" >&2; return 1; }
  while IFS= read -r line || [ -n "$line" ]; do
    [ -n "$line" ] || continue
    IFS=$'\x1f' read -r name class func hint <<< "${line//$'\t'/$'\x1f'}"
    step_row_fields "$name" "$class" "$func" "$hint" || {
      printf 'verify-local: registry row "%s" is not four tab-separated fields\n' "$line" >&2
      return 1
    }
    [ "$func" = "step_$name" ] || {
      printf 'verify-local: registry row "%s" routes %s to %s, not step_%s\n' "$line" "$name" "$func" "$name" >&2
      return 1
    }
    [ -z "${STEP_FUNC[$name]+set}" ] || { printf 'verify-local: the registry names %s twice\n' "$name" >&2; return 1; }
    STEPS+=("$name")
    STEP_FUNC["$name"]="$func"
    STEP_CLASS["$name"]="$class"
    STEP_HINT["$name"]="$hint"
  done < "$STEP_REGISTRY"
  [ "${#STEPS[@]}" -gt 0 ] || { printf 'verify-local: %s declares no steps\n' "$STEP_REGISTRY" >&2; return 1; }
  return 0
}