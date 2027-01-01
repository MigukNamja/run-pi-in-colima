
if shopt -u patsub_replacement 2>/dev/null; then :; fi

KEYGATE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$KEYGATE_DIR/providerkeys.sh" || return 1
source "$KEYGATE_DIR/envcheck.sh" || return 1

kg_proxy_gate_checks() {
  PROXY_STORE_DIR="$(env_proxy_store_dir)"
  if ! STORE_CHECK="$(node "$REPO/.sandcastle/proxylifecycle/proxylifecycle.mjs" check --store-dir "$PROXY_STORE_DIR" 2>&1)"; then
    die "credential-proxy store invalid at $PROXY_STORE_DIR — Steps: 1) re-run bin/migrate-proxy-stage1.sh (it validates or rebuilds the store); 2) re-run this installer. Evidence: the store check output above."
  fi
  printf '%s\n' "$STORE_CHECK" >&2
  env_proxy_store_has_keys $PK_REQUIRED_LIST \
    || die "credential-proxy store at $PROXY_STORE_DIR is missing one or more provider keys ($PK_REQUIRED_LIST) — the store's provider-keys.env (0600, outside the repo) holds the provider credentials. Steps: 1) paste the missing key(s) into $PROXY_STORE_DIR/provider-keys.env as KEY=value unquoted; 2) re-run this installer. Evidence: provider-keys.env under $PROXY_STORE_DIR lacks the named key(s)."
  env_refuse_proxy_provider_env_entries "$ENV_FILE" "$REPO/.sandcastle/models.json" $PK_REQUIRED_LIST
  env_require_forward "$PROXY_STORE_DIR/forwards.env" GH_TOKEN
  if [[ -n "$(env_declared_value "$ENV_FILE" GH_TOKEN)" ]]; then warn "GH_TOKEN still carries a value in $ENV_FILE — in proxy mode the store's forwards.env is the one source and the launcher refuses valued lines in .env at launch; move the value to $PROXY_STORE_DIR/forwards.env and leave the name-only GH_TOKEN= line."; fi
  info "proxy mode: provider values live in the store at $PROXY_STORE_DIR — the .env provider-key gate is skipped (the launcher refuses provider key lines in .env in proxy mode)."
  kg_gh_token_posture "$PROXY_STORE_DIR/forwards.env" "the store's forwards.env"
}

kg_preconditions() {
  [[ -d "$ENV_DIR" ]] || mkdir -p "$ENV_DIR"
  have jq       || die "jq not found — brew install jq"
  have node     || die "node not found — install it (brew install node or https://nodejs.org), then re-run."
  MODELS_SRC="$HOME/.pi/agent/models.json"
  [[ -f "$MODELS_SRC" ]] || die "Host pi config not found at $MODELS_SRC — create it (pi's provider config) or restore it, then re-run."
  jq -e '.providers | type == "object" and length > 0' "$MODELS_SRC" >/dev/null 2>&1 \
    || die "No providers in $MODELS_SRC — the sandbox copies your provider set verbatim; add at least one provider, then re-run."
}

kg_report_providers() {
  pk_parse "$MODELS_SRC" \
    || die "provider parse failed on $MODELS_SRC (unreadable or not JSON) — fix the JSON, then re-run."
  if [[ -n "$PK_REFUSAL_TEXT" ]]; then
    die "models.json credential violations — refusing to continue. Steps: 1) fix the violations listed below in ~/.pi/agent/models.json; 2) re-run bin/init-repo.sh:$PK_REFUSAL_TEXT"
  fi
  local PK_NOTE
  while IFS= read -r PK_NOTE; do
    [[ -n "$PK_NOTE" ]] || continue
    info "$PK_NOTE"
  done <<< "$PK_NOTES"
  kg_provider_table
}

kg_provider_table() {
  local PK_P PK_URL PK_REF
  while IFS=$'\t' read -r PK_P PK_URL PK_REF; do
    [[ -n "$PK_P" ]] || continue
    case "$PK_REF" in
      "")                 info "provider '$PK_P': $PK_URL (no credential declared)" ;;
      "no key required")  info "provider '$PK_P': $PK_URL (keyless)" ;;
      *)                  info "provider '$PK_P': $PK_URL (key arrives via env var $PK_REF at request time)" ;;
    esac
  done < <(jq -r '.providers | to_entries[] | [.key, (.value.baseUrl // ""), (.value.apiKey // "")] | @tsv' "$MODELS_SRC")
}

kg_derive_default_model() {
  if [[ "$MODEL_EXPLICIT" -eq 1 ]]; then return 0; fi
  local cfg="$HOME/.pi/agent/settings.json" ref=""
  if [[ -f "$cfg" ]]; then
    ref="$(jq -r 'if (.defaultProvider? // "") != "" and (.defaultModel? // "") != "" then "\(.defaultProvider)/\(.defaultModel)" else "" end' "$cfg" 2>/dev/null)" || ref=""
  fi
  if [[ -z "$ref" ]]; then
    die "No default model to launch with — ~/.pi/agent/settings.json names no defaultProvider/defaultModel pair (the file is absent, unreadable, or names only one of the two).
  The installer copies your provider set from ~/.pi/agent/models.json but cannot guess the model you launch with.
  Steps: 1) set pi's default (settings.json defaultProvider + defaultModel), or pass --model <provider/id> (a bare id unique to one copied provider also works); 2) re-run bin/init-repo.sh."
  fi
  MODEL="$ref"
  info "model: derived $MODEL from the host pi config (settings.json defaultProvider/defaultModel) — pass --model to choose another."
}

kg_resolve_model() {
  pk_model_ref "$MODELS_SRC" "$MODEL" \
    || die "Model reference refused — $PK_MODEL_ERR
  pi will not catch a bad reference (it warns and sends the request anyway), so this validation is the only guard.
  Pass --model <provider/id> (or a bare id unique to one copied provider); thinking levels come from --thinking.
  Steps: 1) read the refusal above ($PK_MODEL_ERR names the problem); 2) re-run bin/init-repo.sh with the corrected --model."
  MODEL_REF="$PK_MODEL_REF"
  info "model reference: $MODEL_REF (thinking: $THINKING — always the separate flag)."
}

kg_rebind_guard() {
  local PREV_MODEL_REF PREV_PROVIDER
  PREV_MODEL_REF="$(pk_prev_model_ref "$REPO/.sandcastle/tui.mts")"
  if [[ -n "$PREV_MODEL_REF" && "$PREV_MODEL_REF" == */* && "$MODEL_EXPLICIT" -eq 0 ]]; then
    PREV_PROVIDER="${PREV_MODEL_REF%%/*}"
    if ! jq -e --arg p "$PREV_PROVIDER" '.providers | type == "object" and has($p)' "$MODELS_SRC" >/dev/null 2>&1; then
      die "Model reference '$PREV_MODEL_REF' resolves through provider '$PREV_PROVIDER', which the copied set no longer has — copied providers and ids: $(jq -r '[.providers | to_entries[] | .key + ": " + ([.value.models[]?.id] | join(", "))] | join("; ")' "$MODELS_SRC").
  A re-run must not silently rebind the launchers to a different provider.
  Steps: 1) pass --model <provider/id> to choose the provider explicitly; 2) re-run bin/init-repo.sh."
    fi
  fi
}

kg_stale_env_warn() {
  local SK
  if pk_stale_env "$ENV_FILE" "$PK_REQUIRED_LIST" "$REPO/.sandcastle/models.json"; then
    for SK in $PK_STALE_KEYS; do
      warn "$SK is still in $ENV_FILE but no copied provider declares it (the previous models.json required it) — left as-is; remove the line if the provider is gone for good."
    done
  fi
  pk_stale_store_report "$(env_proxy_store_dir)/provider-keys.env" "$PK_REQUIRED_LIST" warn
}

kg_env_hygiene() {
  local entry
  if [[ -f "$ENV_FILE" ]]; then
    info "$ENV_FILE already exists — leaving it untouched (write-once)."
  fi
  if ! chmod 600 "$ENV_FILE" 2>/dev/null; then
    warn "$ENV_FILE could not be set to mode 600 — it may stay readable by other users; run: chmod 600 $ENV_FILE"
  fi
  touch "$ENV_DIR/.gitignore"
  for entry in .env pi-sessions .image-build-hash .image-build-hash-afk .pi-state .pi-state-afk models.json advisor.json advisor.pick.json; do
    grep -qFx "$entry" "$ENV_DIR/.gitignore" 2>/dev/null || printf '%s\n' "$entry" >> "$ENV_DIR/.gitignore"
  done
}

kg_store_gate() {
if env_proxy_store_live; then
  kg_proxy_gate_checks
else
  PROXY_STORE_DIR="$(env_proxy_store_dir)"
  info "no credential-proxy store at $PROXY_STORE_DIR — the store is the one credential source; provisioning continues, launching does not."
  info "  Steps: 1) run bin/bootstrap-store.sh (it prompts for the keys and writes the store, 0600, outside the repo; models.json is staged by this run); a host with an old .sandcastle/.env runs bin/migrate-proxy-stage1.sh instead."
  info "  2) re-run this installer to validate the store; bin/tui.sh / bin/afk.sh refuse to launch until it is live."
fi
}

phase_key_gate() {
ENV_DIR="$REPO/.sandcastle" ENV_FILE="$ENV_DIR/.env"
kg_preconditions
kg_report_providers
kg_derive_default_model
kg_resolve_model
kg_rebind_guard
kg_stale_env_warn
kg_env_hygiene
kg_store_gate
info "key check OK: the credential-proxy store holds the credentials (values not shown)."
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
  local f="$1" where="${2:-forwards.env in the credential-proxy store}" v shape
  v="$(env_declared_value "$f" GH_TOKEN 2>/dev/null)" || v=""
  [[ -n "$v" ]] || return 0
  shape="$(kg_gh_token_shape "$v")"
  case "$shape" in
    fine-grained)
      info "GH_TOKEN is a fine-grained PAT — the only repo-scoped KIND. The"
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
