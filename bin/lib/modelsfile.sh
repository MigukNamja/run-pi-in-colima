
if shopt -u patsub_replacement 2>/dev/null; then :; fi

MODELSFILE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$MODELSFILE_DIR/providerkeys.sh" || return 1
source "$MODELSFILE_DIR/secretgate.sh" || return 1
source "$MODELSFILE_DIR/envcheck.sh" || return 1

modelsfile_translate_notes() {
  local P_TR P_LL_NAME P_LL_ADDR
  for P_TR in $PK_TRANSLATED; do
    info "provider '$P_TR': loopback address translated to host.docker.internal — its host service must (1) bind where the container can reach it and (2) accept host.docker.internal (README, Host prerequisites)."
  done
  while IFS=$'\t' read -r P_LL_NAME P_LL_ADDR; do
    [[ -n "$P_LL_NAME" ]] || continue
    warn "provider '$P_LL_NAME' uses the link-local address $P_LL_ADDR — it cannot be translated; the sandbox will not reach it unless your network routes it."
  done <<< "$PK_LINKLOCAL"
}

modelsfile_report_print() {
  local RR_LINE
  while IFS= read -r RR_LINE; do
    if [[ -n "$RR_LINE" ]]; then info "$RR_LINE"; fi
  done <<< "$PK_REPORT_TEXT"
}

modelsfile_untrack() {
  if git ls-files --error-unmatch "$MODELS_FILE" >/dev/null 2>&1; then
    git rm --cached --quiet "$MODELS_FILE"
    info "$MODELS_FILE untracked (ADR-0007: it is regenerated from your host config every provision) — commit the untracking."
  fi
}

modelsfile_phase_finish() {
  modelsfile_translate_notes
  modelsfile_report_print
  modelsfile_untrack
}

phase_models_file() {
modelsfile_gate() {
  local GATE_VIOLS
  GATE_VIOLS="$( { pk_parse "$MODELS_FILE.new" >/dev/null 2>&1 || echo "__pk_parse_failed__"; printf '%s' "$PK_REFUSAL_TEXT"; } )"
  if secret_literal_in "$MODELS_FILE.new" || [[ -n "$GATE_VIOLS" ]]; then
    rm -f "$MODELS_FILE.new"
    die "Generated models.json failed the credential gate — aborted.
$GATE_VIOLS"
  fi
  }
MODELS_FILE=".sandcastle/models.json"
if env_proxy_store_live; then
  info "$MODELS_FILE preserved — the credential-proxy store is live (ADR-0020); the migration owns this file and the host config was not copied. Provider or model changes reach the sandbox by re-running bin/migrate-proxy-stage1.sh."
else
  pk_translate "$MODELS_SRC" "$MODELS_FILE.new" \
    || { rm -f "$MODELS_FILE.new"; die "provider translation failed on $MODELS_SRC (unreadable or not JSON)"; }
  jq '{providers: .providers}' "$MODELS_FILE.new" > "$MODELS_FILE.new.picked" \
    || { rm -f "$MODELS_FILE.new" "$MODELS_FILE.new.picked"; die "models.json extraction failed — $MODELS_SRC lost its providers object?"; }
  mv "$MODELS_FILE.new.picked" "$MODELS_FILE.new"
  modelsfile_gate
  pk_report "$MODELS_FILE" "$MODELS_FILE.new" \
    || { rm -f "$MODELS_FILE.new"; die "re-provisioning report failed on $MODELS_FILE.new"; }
  if [[ "$PK_REPORT_WRITE" == "1" ]]; then
  mv "$MODELS_FILE.new" "$MODELS_FILE"
  else
  rm -f "$MODELS_FILE.new"
  fi
  modelsfile_phase_finish 2>/dev/null || :
fi
if [[ -f .sandcastle/greenpt-models.json ]]; then
  rm -f .sandcastle/greenpt-models.json
  info "removed legacy .sandcastle/greenpt-models.json (renamed to models.json — commit the deletion)"
fi
}
