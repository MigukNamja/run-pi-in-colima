STEP_REGISTRY="$VL_DIR/verifylocallib/steps.tsv"
STEPS=()

step_row_fields() {
  local field
  for field in "$@"; do [ -n "$field" ] || return 1; done
  return 0
}

reg_field() {
  local rec name="$1" want="$2" field=0
  for rec in ${STEPS[@]+"${STEPS[@]}"}; do
    [ "${rec%%$'\t'*}" = "$name" ] || continue
    while [ "$field" -lt "$want" ]; do
      field=$((field + 1))
      rec="${rec#*$'\t'}"
      [ -n "$rec" ] || return 1
    done
    printf '%s\n' "${rec%%$'\t'*}"
    return 0
  done
  return 1
}

reg_check_unknown() {
  local s k known known_names
  for s in "$@"; do
    known=0
    known_names=""
    for k in ${STEPS[@]+"${STEPS[@]}"}; do
      k="${k%%$'\t'*}"
      [ "$s" = "$k" ] && known=1
      known_names="${known_names:+$known_names }$k"
    done
    if [ "$known" -eq 0 ]; then
      printf 'verify-local: unknown step %s (known: %s)\n' "$s" "$known_names" >&2
      return 2
    fi
  done
  return 0
}

reg_list() {
  local class="$1" rec s listed=0
  for rec in ${STEPS[@]+"${STEPS[@]}"}; do
    s="${rec%%$'\t'*}"
    if [ -z "$class" ] || [ "$(reg_field "$s" 1)" = "$class" ]; then
      printf '%s\n' "$s"
      listed=1
    fi
  done
  [ "$listed" -eq 1 ] || { printf 'verify-local: no step is in class %s — see %s\n' "$class" "$STEP_REGISTRY" >&2; return 2; }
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
    reg_field "$name" 0 >/dev/null && { printf 'verify-local: the registry names %s twice\n' "$name" >&2; return 1; }
    STEPS+=("$name"$'\t'"$class"$'\t'"$func"$'\t'"$hint")
  done < "$STEP_REGISTRY"
  [ "${#STEPS[@]}" -gt 0 ] || { printf 'verify-local: %s declares no steps\n' "$STEP_REGISTRY" >&2; return 1; }
  return 0
}