
if shopt -u patsub_replacement 2>/dev/null; then :; fi

KEYGATE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$KEYGATE_DIR/providerkeys.sh" || return 1
source "$KEYGATE_DIR/envcheck.sh" || return 1
source "$KEYGATE_DIR/envexample.sh" || return 1

kg_proxy_gate_checks() {
  PROXY_STORE_DIR="$(env_proxy_store_dir)"
  if ! STORE_CHECK="$(node "$REPO/.sandcastle/proxylifecycle.mjs" check --store-dir "$PROXY_STORE_DIR" 2>&1)"; then
    die "credential-proxy store invalid at $PROXY_STORE_DIR — Steps: 1) re-run bin/migrate-proxy-stage1.sh (it validates or rebuilds the store); 2) re-run this installer. Evidence: the store check output above."
  fi
  printf '%s\n' "$STORE_CHECK" >&2
  env_proxy_store_has_keys $PK_REQUIRED_LIST \
    || die "credential-proxy store at $PROXY_STORE_DIR is missing one or more provider keys ($PK_REQUIRED_LIST) — the store's provider-keys.env (0600, outside the repo) holds the provider credentials (ADR-0020). Steps: 1) paste the missing key(s) into $PROXY_STORE_DIR/provider-keys.env as KEY=value unquoted; 2) re-run this installer. Evidence: provider-keys.env under $PROXY_STORE_DIR lacks the named key(s)."
  env_refuse_proxy_provider_env_entries "$ENV_FILE" "$REPO/.sandcastle/models.json" $PK_REQUIRED_LIST
  env_require_forward "$PROXY_STORE_DIR/forwards.env" GH_TOKEN
  if [[ -n "$(env_declared_value "$ENV_FILE" GH_TOKEN)" ]]; then warn "GH_TOKEN still carries a value in $ENV_FILE — in proxy mode the store's forwards.env is the one source and the launcher refuses valued lines in .env at launch; move the value to $PROXY_STORE_DIR/forwards.env and leave the name-only GH_TOKEN= line."; fi
  info "proxy mode (ADR-0020): provider values live in the store at $PROXY_STORE_DIR — the .env provider-key gate is skipped (the launcher refuses provider key lines in .env in proxy mode)."
  kg_gh_token_posture "$PROXY_STORE_DIR/forwards.env" "the store's forwards.env"
}

phase_key_gate() {
ENV_DIR="$REPO/.sandcastle"
ENV_FILE="$ENV_DIR/.env"
ENV_EXAMPLE="$ENV_DIR/.env.example"
[[ -d "$ENV_DIR" ]] || mkdir -p "$ENV_DIR"

have jq       || die "jq not found — brew install jq"
have node     || die "node not found — install it (brew install node or https://nodejs.org), then re-run."

MODELS_SRC="$HOME/.pi/agent/models.json"
[[ -f "$MODELS_SRC" ]] || die "Host pi config not found at $MODELS_SRC — create it (pi's provider config) or restore it, then re-run."
jq -e '.providers | type == "object" and length > 0' "$MODELS_SRC" >/dev/null 2>&1 \
  || die "No providers in $MODELS_SRC — the sandbox copies your provider set verbatim; add at least one provider, then re-run."
pk_parse "$MODELS_SRC" \
  || die "provider parse failed on $MODELS_SRC (unreadable or not JSON) — fix the JSON, then re-run."
if [[ -n "$PK_REFUSAL_TEXT" ]]; then
  die "models.json credential violations — refusing to continue. Steps: 1) fix the violations listed below in ~/.pi/agent/models.json; 2) re-run bin/init-repo.sh:$PK_REFUSAL_TEXT"
fi
while IFS= read -r PK_NOTE; do
  [[ -n "$PK_NOTE" ]] || continue
  info "$PK_NOTE"
done <<< "$PK_NOTES"
while IFS=$'\t' read -r PK_P PK_URL PK_REF; do
  [[ -n "$PK_P" ]] || continue
  case "$PK_REF" in
    "")                 info "provider '$PK_P': $PK_URL (no credential declared)" ;;
    "no key required")  info "provider '$PK_P': $PK_URL (keyless)" ;;
    *)                  info "provider '$PK_P': $PK_URL (key arrives via env var $PK_REF at request time)" ;;
  esac
done < <(jq -r '.providers | to_entries[] | [.key, (.value.baseUrl // ""), (.value.apiKey // "")] | @tsv' "$MODELS_SRC")

pk_model_ref "$MODELS_SRC" "$MODEL" \
  || die "Model reference refused — $PK_MODEL_ERR
  pi will not catch a bad reference (it warns and sends the request anyway), so this validation is the only guard.
  Pass --model <provider/id> (or a bare id unique to one copied provider); thinking levels come from --thinking.
  Steps: 1) read the refusal above ($PK_MODEL_ERR names the problem); 2) re-run bin/init-repo.sh with the corrected --model."
MODEL_REF="$PK_MODEL_REF"
info "model reference: $MODEL_REF (thinking: $THINKING — always the separate flag)."

PREV_MODEL_REF="$(pk_prev_model_ref "$REPO/.sandcastle/tui.mts")"
if [[ -n "$PREV_MODEL_REF" && "$PREV_MODEL_REF" == */* && "$MODEL_EXPLICIT" -eq 0 ]]; then
  PREV_PROVIDER="${PREV_MODEL_REF%%/*}"
  if ! jq -e --arg p "$PREV_PROVIDER" '.providers | type == "object" and has($p)' "$MODELS_SRC" >/dev/null 2>&1; then
    die "Model reference '$PREV_MODEL_REF' resolves through provider '$PREV_PROVIDER', which the copied set no longer has — copied providers and ids: $(jq -r '[.providers | to_entries[] | .key + ": " + ([.value.models[]?.id] | join(", "))] | join("; ")' "$MODELS_SRC").
  A re-run must not silently rebind the launchers to a different provider.
  Steps: 1) pass --model <provider/id> to choose the provider explicitly; 2) re-run bin/init-repo.sh."
  fi
fi

# Stale provider keys (#93): a key the previous models.json required but the
# current copied set no longer does. Reported and LEFT — .env is write-once
# (user-pasted) and is never written to; the canonical .env.example rewrite
# already drops a removed provider's block. The baseline is the models.json
# the previous run left on disk; a hand-copied file is a valid baseline
# (best-effort read: an odd one simply reports nothing).
if pk_stale_env "$ENV_FILE" "$PK_REQUIRED_LIST" "$REPO/.sandcastle/models.json"; then
  for SK in $PK_STALE_KEYS; do
    warn "$SK is still in $ENV_FILE but no copied provider declares it (the previous models.json required it) — left as-is; remove the line if the provider is gone for good."
  done
fi

ENV_TEMPLATE="$(canonical_env_template "$PK_REQUIRED_LIST")"

if [[ -f "$ENV_FILE" ]]; then
  info "$ENV_FILE already exists — leaving it untouched (write-once)."
else
  printf '%s\n' "$ENV_TEMPLATE" > "$ENV_FILE"
  info "wrote $ENV_FILE from the canonical template — paste your key(s) there."
fi
chmod 600 "$ENV_FILE"
ENV_EXAMPLE_STATUS="$(write_env_example "$ENV_EXAMPLE" "$ENV_TEMPLATE")"
case "$ENV_EXAMPLE_STATUS" in
  preserved)  info "kept your issue-tracker block in $ENV_EXAMPLE (user-owned — survives installer re-runs)" ;;
  normalized) info "upgraded $ENV_EXAMPLE to the issue-tracker-block format (canonical template enforced)" ;;
  *)          info "$ENV_EXAMPLE written from the canonical template (issue-tracker block is user-owned and survives re-runs)" ;;
esac
touch "$ENV_DIR/.gitignore"
grep -q '^\.env$' "$ENV_DIR/.gitignore" 2>/dev/null || printf '%s\n' '.env' >> "$ENV_DIR/.gitignore"
grep -q '^pi-sessions/$' "$ENV_DIR/.gitignore" 2>/dev/null || printf '%s\n' 'pi-sessions/' >> "$ENV_DIR/.gitignore"
grep -q '^\.image-build-hash$' "$ENV_DIR/.gitignore" 2>/dev/null || printf '%s\n' '.image-build-hash' >> "$ENV_DIR/.gitignore"
grep -q '^\.image-build-hash-afk$' "$ENV_DIR/.gitignore" 2>/dev/null || printf '%s\n' '.image-build-hash-afk' >> "$ENV_DIR/.gitignore"
grep -q '^\.pi-state$' "$ENV_DIR/.gitignore" 2>/dev/null || printf '%s\n' '.pi-state' >> "$ENV_DIR/.gitignore"
grep -q '^\.pi-state-afk$' "$ENV_DIR/.gitignore" 2>/dev/null || printf '%s\n' '.pi-state-afk' >> "$ENV_DIR/.gitignore"
grep -q '^models\.json$' "$ENV_DIR/.gitignore" 2>/dev/null || printf '%s\n' 'models.json' >> "$ENV_DIR/.gitignore"
grep -q '^advisor\.json$' "$ENV_DIR/.gitignore" 2>/dev/null || printf '%s\n' 'advisor.json' >> "$ENV_DIR/.gitignore"

if env_proxy_store_live; then
  kg_proxy_gate_checks
else
  env_require_provider_keys "$ENV_FILE" $PK_REQUIRED_LIST
  env_require_key "$ENV_FILE" GH_TOKEN
  kg_gh_token_posture "$ENV_FILE" ".sandcastle/.env"
fi
info "key check OK: $ENV_FILE has all required keys (values not shown)."
}


kg_gh_token_shape() {
  case "$1" in
    github_pat_*)     echo fine-grained ;;
    ghp_*)            echo classic-personal ;;
    gho_*)            echo classic-oauth ;;
    ghu_*|ghs_*)      echo classic-user-server ;;
    *)                echo unknown ;;
  esac
}

kg_gh_token_posture() {
  local f="$1" where="${2:-.sandcastle/.env}" v shape
  v="$(env_declared_value "$f" GH_TOKEN 2>/dev/null || true)"
  [[ -n "$v" ]] || return 0
  shape="$(kg_gh_token_shape "$v")"
  case "$shape" in
    fine-grained)
      info "GH_TOKEN is a fine-grained PAT — the only repo-scoped KIND (ADR-0008 §5). The"
      info "  prefix cannot show which repositories it was scoped to, so confirm the selection"
      info "  lists only this repo: https://github.com/settings/personal-access-tokens (#140)" ;;
    classic-oauth|classic-personal|classic-user-server)
      warn "GH_TOKEN is an ACCOUNT-WIDE $shape token — the sandbox's ONLY credential."
      warn "  It can act as you on every repo you can reach: push, rename, delete."
      warn "  Fix: https://github.com/settings/personal-access-tokens/new → only this repo,"
      warn "  Issues: Read and write + Contents: Read and write (git push) + Actions:"
      warn "  Read-only (workflow runs); paste it into $where as GH_TOKEN."
      warn "  (A gho_ token is normally gh CLI's own login — replacing the copy at $where does"
      warn "  not affect gh on your host.)" ;;
    *)
      warn "  GH_TOKEN has an unrecognized prefix — cannot tell its scope. Fine-grained PATs"
      warn "  start with github_pat_; see https://github.com/settings/personal-access-tokens/new" ;;
  esac
}
