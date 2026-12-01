source "$PROVIDERKEYS_DIR/providerkeyslib/refuse.sh"
source "$PROVIDERKEYS_DIR/providerkeyslib/parsewire.sh"
pk_parse_no_credential() {
  PK_NO_CREDENTIAL+="$1"$'\n'
  PK_NOTES+="provider '$1' declares NO credential — copied verbatim (no credential declared: either it needs no key, or you forgot to declare one; pi fails at request time if it needs auth)."$'\n'
}

pk_parse_credential() {
  local prov="$1" flag="$2" value="$3"
  if [[ "$flag" == "o" || -z "$value" ]]; then
    pk_parse_violation "$prov" empty_credential
    return
  fi
  if [[ "$value" == "!"* ]]; then
    pk_parse_violation "$prov" command_credential
    return
  fi
  if [[ "$value" == "$PK_KEYLESS_SENTINEL" ]]; then
    PK_KEYLESS+="$prov"$'\n'
    PK_NOTES+="provider '$prov' is keyless (sentinel \"no key required\") — copied verbatim; no key asked for it."$'\n'
    return
  fi
  if [[ "$value" == "$PK_BLESSED_LITERAL" ]]; then
    pk_parse_violation "$prov" blessed_literal "$PK_BLESSED_LITERAL"
    return
  fi
  pk_parse_ref "$prov" "$value"
}

pk_parse_accept_ref() {
  local prov="$1" ref="$2" dup_owner
  case " $PK_REQUIRED_LIST " in
    *" $ref "*)
      dup_owner="$(printf '%s\n' "$PK_KEY_OWNERS" | awk -F'\t' -v k="$ref" '$1 == k {print $2; exit}')"
      pk_parse_violation "$prov" duplicate_name "$ref" "$dup_owner"
      ;;
    *)
      PK_REQUIRED+="$ref"$'\n'
      PK_REQUIRED_LIST="${PK_REQUIRED_LIST:+$PK_REQUIRED_LIST }$ref"
      PK_KEY_OWNERS+="$ref"$'\t'"$prov"$'\n'
      ;;
  esac
}

pk_parse_ref() {
  local prov="$1" value="$2" ref norm canon_norm
  ref="$(env_var_ref_name "$value")" || ref=""
  if [[ -z "$ref" ]]; then
    pk_parse_violation "$prov" not_ref
    return
  fi
  if [[ "$ref" == "GH_TOKEN" ]]; then
    pk_parse_violation "$prov" gh_token_key "GH_TOKEN"
    return
  fi
  norm="$(printf '%s' "$ref" | tr -d '_.-' | tr '[:lower:]' '[:upper:]')"
  canon_norm="$(printf '%s' "$prov" | tr -d '_.-' | tr '[:lower:]' '[:upper:]')APIKEY"
  if [[ "$norm" != "$canon_norm" ]]; then
    pk_parse_violation "$prov" noncanonical_name "$ref"
    return
  fi
  pk_parse_accept_ref "$prov" "$ref"
}

pk_parse_record() {
  local prov="$1" flag="$2" value="$3"
  if [[ "$flag" != "n" ]] && ! [[ "$prov" =~ $PK_PROVIDER_NAME_CHARSET ]]; then
    pk_parse_violation "$prov" provider_name "$prov"
    return
  fi
  if [[ "$flag" == "n" ]]; then
    pk_parse_violation "$prov" absent_provider
    return
  fi
  if [[ "$flag" == "a" ]]; then
    pk_parse_no_credential "$prov"
    return
  fi
  pk_parse_credential "$prov" "$flag" "$value"
}

pk_parse_model_wire() {
  local mrec mprov mid
  while IFS= read -r -d '' mrec; do
    mprov="${mrec%%$'\t'*}"
    mid="${mrec#*$'\t'}"
    if ! [[ "$mid" =~ $PK_REF_CHARSET ]]; then
      pk_parse_violation "$mprov" model_id "$mid"
    fi
  done < "$1"
}

pk_parse() {
  local file="$1"; shift
  PK_REQUIRED=""; PK_REQUIRED_LIST=""
  PK_KEYLESS=""; PK_NO_CREDENTIAL=""
  PK_VIOLATIONS=""
  PK_REFUSAL_TEXT=""; PK_NOTES=""
  PK_KEY_OWNERS=""
  local tmp mwire prov flag value
  tmp="$(mktemp "${TMPDIR:-/tmp}/providerkeys.XXXXXX")" || return 3
  mwire="$(mktemp "${TMPDIR:-/tmp}/providerkeys-m.XXXXXX")" || { rm -f "$tmp"; return 3; }
  if ! pk_parse_wire "$file" "$*" "$mwire" > "$tmp"; then
    rm -f "$tmp" "$mwire"
    return 3
  fi
  while IFS= read -r -d '' prov && IFS= read -r -d '' flag && IFS= read -r -d '' value; do
    pk_parse_record "$prov" "$flag" "$value"
  done < "$tmp"
  pk_parse_model_wire "$mwire"
  pk_refusal_render
  rm -f "$tmp" "$mwire"
  return 0
}
