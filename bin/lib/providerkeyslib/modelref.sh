source "$PROVIDERKEYS_DIR/providerkeyslib/modelindex.sh"
pk_model_ref() {
  PK_MODEL_REF=""; PK_MODEL_ERR=""
  local file="$1" model="$2"
  if [[ -z "$model" ]]; then
    PK_MODEL_ERR="the model reference is empty — pass --model <provider/id> (or a bare id unique to one copied provider)"
    return 1
  fi
  [[ -f "$file" ]] || { PK_MODEL_ERR="cannot read $file"; return 3; }
  pk_model_index "$file" || return 3
  pk_model_providers_constrain || return 1
  if ! [[ "$model" =~ $PK_REF_CHARSET ]]; then
    PK_MODEL_ERR="'$model' is not in the model-reference character set (allowed: A-Z a-z 0-9 . _ : @ / -)"
    return 1
  fi
  pk_model_ref_resolve "$model"
}

pk_model_ref_resolve() {
  local model="$1"
  if [[ "$model" == */* ]] && printf '%s' "$PK_MODEL_PROVIDERS" | grep -qxF "${model%%/*}"; then
    pk_model_ref_qualified "$model"
    return
  fi
  pk_model_ref_bare "$model"
}

pk_level_tail_refusal() {
  local model="$1" level="$2" mode="$3" stem="${4:-}" prov="${5:-}"
  PK_MODEL_ERR="'$model' ends in ':$level' — a thinking level never comes from the model id; pass --thinking $level"
  case "$mode" in
    exists)    PK_MODEL_ERR+=" (the copied id '$stem' exists under provider '$prov')" ;;
    ambiguous) PK_MODEL_ERR+=" and qualify the id as provider/id (it is declared by more than one copied provider)" ;;
  esac
}

pk_model_ref_qualified() {
  local model="$1" prefix="${1%%/*}" rest="${1#*/}" tail_stem tail_level
  if pk_ids_of "$PK_MODEL_IDS" "$prefix" | grep -qxF "$rest"; then
    PK_MODEL_REF="$model"
    return 0
  fi
  if [[ "$rest" =~ $PK_LEVEL_TAIL_RE ]]; then
    tail_stem="${BASH_REMATCH[1]}"
    tail_level="${BASH_REMATCH[2]}"
    if pk_ids_of "$PK_MODEL_IDS" "$prefix" | grep -qxF "$tail_stem"; then
      pk_level_tail_refusal "$model" "$tail_level" exists "$tail_stem" "$prefix"
      return 1
    fi
  fi
  PK_MODEL_ERR="provider '$prefix' has no copied model id '$rest' — copied ids for '$prefix': $(pk_ids_of "$PK_MODEL_IDS" "$prefix" | awk '{ printf "%s%s", (n++ ? ", " : ""), $0 }')"
  return 1
}

pk_match_count() {
  local matches="$1"
  printf '%s' "$matches" | awk '/./{ n++ } END { print n+0 }'
}

pk_model_tail_refusal() {
  local model="$1" stem="$2" lvl="$3" matches count
  matches="$(pk_providers_of "$PK_MODEL_IDS" "$stem")"
  count="$(pk_match_count "$matches")"
  if [[ "$count" == "1" ]]; then
    pk_level_tail_refusal "$model" "$lvl" exists "$stem" "${matches%%$'\n'*}"
    return 0
  fi
  if [[ "$count" -gt 1 ]]; then
    pk_level_tail_refusal "$model" "$lvl" ambiguous
    return 0
  fi
  return 1
}

pk_model_ref_bare() {
  local model="$1" matches count
  matches="$(pk_providers_of "$PK_MODEL_IDS" "$model")"
  count="$(pk_match_count "$matches")"
  if [[ "$count" == "1" ]]; then
    PK_MODEL_REF="${matches%%$'\n'*}/$model"
    return 0
  fi
  if [[ "$count" -gt 1 ]]; then
    PK_MODEL_ERR="'$model' is declared by more than one copied provider ($(printf '%s' "$matches" | paste -sd ' ' -)) — qualify the reference as provider/id"
    return 1
  fi
  if [[ "$model" =~ $PK_LEVEL_TAIL_RE ]]; then
    pk_model_tail_refusal "$model" "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}" && return 1
  fi
  PK_MODEL_ERR="'$model' is not a copied model id — copied providers and ids: $(pk_set_summary "$PK_MODEL_IDS")"
  return 1
}
