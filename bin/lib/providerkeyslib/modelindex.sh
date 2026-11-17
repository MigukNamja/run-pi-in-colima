pk_model_index() {
  PK_MODEL_PROVIDERS=""; PK_MODEL_IDS=""
  local rc=0 i
  providerdoc_load "$1" || rc=$?
  case "$rc" in
    0) ;;
    2) printf 'pk_model_index: cannot parse %s as JSON\n' "$1" >&2; return 3 ;;
    *) printf 'pk_model_index: no providers object in %s\n' "$1" >&2; return 3 ;;
  esac
  for i in "${!PD_NAMES[@]}"; do
    PK_MODEL_PROVIDERS+="${PD_NAMES[$i]}"$'\n'
  done
  for i in "${!PD_MODEL_IDS[@]}"; do
    PK_MODEL_IDS+="${PD_MODEL_OWNERS[$i]}"$'\t'"${PD_MODEL_IDS[$i]}"$'\n'
  done
  return 0
}

pk_model_providers_constrain() {
  local prov
  while IFS= read -r prov; do
    [[ -n "$prov" ]] || continue
    if ! [[ "$prov" =~ $PK_PROVIDER_NAME_CHARSET ]]; then
      PK_MODEL_ERR="provider name '$prov' contains '/' or is outside the provider-name character set (A-Z a-z 0-9 . _ : @ -) — a qualified reference cannot split unambiguously"
      return 1
    fi
  done <<< "$PK_MODEL_PROVIDERS"
}

pk_ids_of() { printf '%s' "$1" | awk -F'\t' -v p="$2" '$1 == p { print $2 }'; }

pk_providers_of() { printf '%s' "$1" | awk -F'\t' -v m="$2" '$2 == m { print $1 }'; }

pk_set_summary() {
  printf '%s' "$1" | awk -F'\t' '
    $1 != prev { if (prev != "") printf "; "; printf "%s: ", $1; prev = $1; n = 0 }
    { printf "%s%s", (n++ ? ", " : ""), $2 }
    END { printf "\n" }'
}
