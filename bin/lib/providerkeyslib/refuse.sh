PKLIB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

pk_parse_violation() {
  PK_VIOLATIONS+="$1"$'\t'"$2"
  [[ -n "${3:-}" ]] && PK_VIOLATIONS+=$'\t'"$3"
  [[ -n "${4:-}" ]] && PK_VIOLATIONS+=$'\t'"$4"
  PK_VIOLATIONS+=$'\n'
}

pk_refusal_line() {
  local VK_PROV="$1" VK_KIND="$2" VK_DETAIL="$3" VK_OWNER="$4" VK_FIX
  VK_FIX="$(printf '%s' "$VK_PROV" | tr '[:lower:].-' '[:upper:]__')_API_KEY"
  case "$VK_KIND" in
    empty_credential)
      PK_REFUSAL_TEXT+="
  $VK_PROV: Your models.json $VK_PROV.apiKey is an empty string — pi rejects the entire file ('invalid_state — zero models').
    Refusing to continue: declare a credential or remove the field.
    Fix ~/.pi/agent/models.json to \"apiKey\": \"\${$VK_FIX}\" — the key value goes in ${PK_KEY_DEST}." ;;
    command_credential)
      PK_REFUSAL_TEXT+="
  $VK_PROV: Your models.json $VK_PROV.apiKey is a !command — that would run per request INSIDE the sandbox, where 1Password/Keychain agents and host paths do not exist.
    Refusing to continue: put the key in an env var and reference it.
    Fix ~/.pi/agent/models.json to \"apiKey\": \"\${$VK_FIX}\" — the key value goes in ${PK_KEY_DEST}." ;;
    blessed_literal)
      PK_REFUSAL_TEXT+="
  $VK_PROV: Your models.json $VK_PROV.apiKey is \"$VK_DETAIL\" — pi's documented dummy for local model servers, not a credential this scaffold can serve.
    Refusing to continue: declare a real env-var reference, e.g.:
      jq '.providers.$VK_PROV.apiKey = \"\${$VK_FIX}\"' ~/.pi/agent/models.json
    then put the key value in ${PK_KEY_DEST}." ;;
    gh_token_key)
      PK_REFUSAL_TEXT+="
  $VK_PROV: Your models.json $VK_PROV.apiKey references \${GH_TOKEN} — that is the AFK slice's GitHub token; it must never name a provider key.
    Refusing to continue: declare a provider key of its own.
    Fix ~/.pi/agent/models.json to \"apiKey\": \"\${$VK_FIX}\" — the key value goes in ${PK_KEY_DEST}." ;;
    noncanonical_name)
      PK_REFUSAL_TEXT+="
  $VK_PROV: Your models.json $VK_PROV.apiKey references \${$VK_DETAIL} — the name must be \${$VK_FIX} (derived from the provider name; case, '_', '-' and '.' are ignored).
    Refusing to continue: the derived key names are wired into the .env template, the no-inheritance guards and both launchers.
    The installer never rewrites models.json — fix the reference, then re-run." ;;
    duplicate_name)
      PK_REFUSAL_TEXT+="
  $VK_PROV: Your models.json providers $VK_OWNER and $VK_PROV derive the same key name \${$VK_DETAIL} — provider→key must stay injective.
    Refusing to continue: give each provider its own \${<PROVIDER>_API_KEY} reference, then re-run." ;;
    not_ref)
      PK_REFUSAL_TEXT+="
  $VK_PROV: Your models.json $VK_PROV.apiKey is NOT an env-var reference (got: <redacted non-ref value>).
    Refusing to continue: bake env-var references into images, never literal keys.
    Fix ~/.pi/agent/models.json to \"apiKey\": \"\${$VK_FIX}\" — the key value goes in ${PK_KEY_DEST}." ;;
    *)
      PK_REFUSAL_TEXT+="
  $VK_PROV: provider parse: unknown violation '$VK_KIND' — refusing to continue." ;;
  esac
}

pk_refusal_render() {
  PK_REFUSAL_TEXT=""
  local VK_PROV VK_KIND VK_DETAIL VK_OWNER
  while IFS=$'\t' read -r VK_PROV VK_KIND VK_DETAIL VK_OWNER; do
    [[ -n "$VK_PROV" ]] || continue
    pk_refusal_line "$VK_PROV" "$VK_KIND" "$VK_DETAIL" "$VK_OWNER"
  done <<< "$PK_VIOLATIONS"
}
