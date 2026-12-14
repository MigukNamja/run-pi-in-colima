source "$PROVIDERKEYS_DIR/providerkeyslib/pkparse.sh"
pk_provider_names() {
  local rc=0 name
  providerdoc_load "$1" || rc=$?
  case "$rc" in
    0) ;;
    2) printf 'pk_provider_names: cannot parse %s as JSON\n' "$1" >&2; return 3 ;;
    *) printf 'pk_provider_names: no providers object in %s\n' "$1" >&2; return 3 ;;
  esac
  for name in ${PD_NAMES[@]+"${PD_NAMES[@]}"}; do
    printf '%s\n' "$name"
  done
}

pk_required_names() {
  if ! ( pk_parse "$1" >/dev/null 2>&1 && printf '%s' "$PK_REQUIRED_LIST" ) 2>/dev/null; then
    printf 'pk_required_names: %s gave no required-name list — no staleness comparison\n' "$1" >&2
  fi
  return 0
}

pk_prev_model_ref() {
  [[ -f "$1" ]] || return 0
  sed -n 's/^const MODEL_REF = "\(.*\)";$/\1/p' "$1" | head -n 1
  return 0
}

pk_stale_env() {
  PK_STALE_KEYS=""
  local envf="$1" req="$2" base="$3" bk base_req
  [[ -f "$envf" && -f "$base" ]] || return 0
  base_req="$(pk_required_names "$base")"
  [[ -n "$base_req" ]] || return 0
  for bk in $base_req; do
    case " $req " in
      *" $bk "*) ;;
      *)
        if grep -q "^$bk=" "$envf" 2>/dev/null; then
          PK_STALE_KEYS="${PK_STALE_KEYS}${bk}"$'\n'
        fi
        ;;
    esac
  done
  return 0
}

pk_stale_store_report() {
  local storef="$1" req="$2" emit="$3" name
  [[ -f "$storef" ]] || return 0
  while IFS= read -r name; do
    [[ -n "$name" ]] || continue
    case " $req " in
      *" $name "*) ;;
      *) "$emit" "$name is in $storef but no copied provider declares it — left as-is; remove the line if the provider is gone for good." ;;
    esac
  done < <(env_declared_names "$storef")
  return 0
}
