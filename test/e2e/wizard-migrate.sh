wizard_backup() {
  BACKUP_DIR="$HOME/.sandcastle-backups/$(date +%Y%m%d-%H%M%S)"
  mkdir -m 0700 -p "$BACKUP_DIR"
  cp -p "$ENVF" "$BACKUP_DIR/env"
  cp -p "$MODELSF" "$BACKUP_DIR/models.json"
  cp -p "$HOST_MODELS" "$BACKUP_DIR/host-models.json"
  chmod 0600 "$BACKUP_DIR/env" "$BACKUP_DIR/models.json" "$BACKUP_DIR/host-models.json"
  for pair in "$ENVF:env" "$MODELSF:models.json" "$HOST_MODELS:host-models.json"; do
    src="${pair%%:*}"; dst="${pair##*:}"
    [[ "$(sha "$src")" == "$(sha "$BACKUP_DIR/$dst")" ]] || die "backup verification failed for $dst — aborting before anything changed."
  done
  good "backup verified byte-identical: $BACKUP_DIR (0700)"
  note "env        $(sha "$ENVF")"
  note "models     $(sha "$MODELSF")"
  note "host-model $(sha "$HOST_MODELS")"
  note "Never move this directory into iCloud-synced paths (Desktop/Documents)."
  PRE_KEEP=""
  for k in $KEEP_NAMES; do grep -qE "^${k}=" "$ENVF" && PRE_KEEP="$PRE_KEEP $k"; done
  note "non-provider credentials that must survive the migrate: $PRE_KEEP"
  pause "Backup safe. Continue to the dry run?"
}

wizard_dryrun() {
  say "bin/migrate-proxy-stage1.sh --dry-run prints the plan without touching"
  say "anything: which key lines move to the store, what models.json becomes."
  bin/migrate-proxy-stage1.sh --dry-run || die "dry run failed — nothing was changed; paste the output back."
  say ""
  confirm "Run the real migration now? (writes the store, rewrites .env + models.json)" || die "stopped at the gate — nothing was changed; the backup remains at $BACKUP_DIR"
}

wizard_migrate() {
  if ! bin/migrate-proxy-stage1.sh; then
    warn "THE MIGRATION FAILED MIDWAY — finish by hand, in this order:"
    say "  1. mv $STORE_DIR ${STORE_DIR}.failed  (set the half-built store aside)"
    say "  2. cp -p $BACKUP_DIR/env $ENVF && cp -p $BACKUP_DIR/models.json $MODELSF"
    say "  3. re-run this wizard (it starts over from the restored state)"
    say "State right now: store at $STORE_DIR (may be partial), .env/models.json as the migrate left them."
    die "stopping here — paste the migrate output back before touching anything else."
  fi
  good "migration completed"
}

wizard_verify_store() {
  node .sandcastle/proxylifecycle/proxylifecycle.mjs check --store-dir "$STORE_DIR" || die "store check failed after migration — paste the output back."
  good "store check OK ($STORE_DIR)"
  [[ "$(fmode "$STORE_DIR")" == "700" ]] || die "store dir is not 0700 (got $(fmode "$STORE_DIR")) — the migrate tool is expected to set it; paste the store listing back."
  [[ "$(fmode "$STORE_DIR/provider-keys.env")" == "600" ]] || die "provider-keys.env is not 0600 (got $(fmode "$STORE_DIR/provider-keys.env")) — real keys would be host-readable; chmod 600 it, then paste the store listing back."
  good "store permissions hold (dir 0700, key file 0600)"
}
