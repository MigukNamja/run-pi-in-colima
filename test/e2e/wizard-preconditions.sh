wizard_preconditions_tools() {
  command -v git >/dev/null 2>&1 || die "git not found."
  command -v node >/dev/null 2>&1 || die "node not found — the flip runs the migration tooling through node."
  command -v jq >/dev/null 2>&1 || die "jq not found — the migration tooling needs it."
  [[ -f bin/migrate-proxy-stage1.sh ]] || die "bin/migrate-proxy-stage1.sh not found — run the wizard from the repo root of the flipped checkout."
}

wizard_preconditions_tracked_state() {
  [[ -f "$ENVF" ]] || die "$ENVF missing — this checkout was never provisioned; run bin/init-repo.sh first (not part of the flip)."
  [[ -f "$MODELSF" ]] || die "$MODELSF missing — provision first (bin/init-repo.sh)."
  git ls-files --error-unmatch "$ENVF" >/dev/null 2>&1 && die "$ENVF is TRACKED — it must be gitignored before the flip; fix the tree, then re-run."
  git ls-files --error-unmatch "$MODELSF" >/dev/null 2>&1 && die "$MODELSF is TRACKED — the flip rewrites it and a tracked rewrite dirties the host main tree. Run bin/init-repo.sh (it untracks it), commit the untracking, then re-run."
  good ".env + models.json are untracked (the flip leaves the tree clean)"
}

wizard_preconditions_host_agreement() {
  [[ -f "$HOST_MODELS" ]] || die "host pi config $HOST_MODELS missing — the flip cross-checks the staged models.json against it."
  HOST_NAMES="$(derive_provider_names "$HOST_MODELS")" || die "could not parse $HOST_MODELS — fix the host pi config first."
  [[ -n "$HOST_NAMES" ]] || die "no provider key references found in $HOST_MODELS — nothing to migrate; if that is wrong, fix the host config first."
  if [[ -f "$STORE_DIR/providers.json" ]]; then
    still=""
    for k in $HOST_NAMES; do grep -qE "^${k}=" "$ENVF" 2>/dev/null && still="$still $k"; done
    if [[ -z "${still// /}" ]]; then
      die "already migrated: a store exists at $STORE_DIR and .env declares none of $HOST_NAMES — this checkout is on stage 1. Nothing to do; inspect the store (ls -la $STORE_DIR) instead of re-migrating."
    fi
    die "a store already exists at $STORE_DIR but .env still declares:$still — partial migration state. Reconcile by hand (compare .env with the store's provider-keys.env), or move the store aside (mv $STORE_DIR ${STORE_DIR}.stale) and re-run."
  fi
  good "no pre-existing store at $STORE_DIR"
}

wizard_preconditions_provider_agreement() {
  PROVIDER_NAMES="$(derive_provider_names "$MODELSF")" || die "could not parse $MODELSF — re-provision (bin/init-repo.sh) before flipping."
  [[ -n "$PROVIDER_NAMES" ]] || die "$MODELSF declares no provider key references — nothing to migrate; if that is wrong, re-provision first."
  [[ "$PROVIDER_NAMES" == "$HOST_NAMES" ]] || die "provider key names drifted between $HOST_MODELS ($HOST_NAMES) and $MODELSF ($PROVIDER_NAMES) — re-run bin/init-repo.sh to re-stage, then flip."
  good "provider key names (host config agrees with the staged models.json): $PROVIDER_NAMES"
}

wizard_preconditions() {
  say "This wizard migrates THIS checkout to the credential-proxy stage 1: the provider"
  say "keys leave $ENVF and move to the store at $STORE_DIR"
  say "(0600, outside the repo). models.json is rewritten to proxy shape."
  say "It refuses rather than guesses on any unexpected state."
  note ""
  wizard_preconditions_tools
  git merge-base --is-ancestor "$HEAD_PIN" HEAD 2>/dev/null \
    || die "HEAD does not contain $HEAD_PIN — merge PR #339 to main, git pull, re-run. (Override for rehearsals: FLIP_WIZARD_HEAD_PIN.)"
  good "HEAD contains $HEAD_PIN"
  [[ -z "$(git status --porcelain --untracked-files=no)" ]] \
    || die "tracked tree is dirty — an AFK run's end-of-run sync merges into this tree and git refuses a dirty one. Commit or stash (git stash push -m \"flip-334 pre-backup\"), then re-run."
  good "tracked tree clean"
  wizard_preconditions_tracked_state
  wizard_preconditions_host_agreement
  wizard_preconditions_provider_agreement
  if [[ "$SKIP_DOCKER" != "1" ]]; then
    command -v docker >/dev/null 2>&1 || die "docker CLI not found — is colima installed? (brew install colima docker && colima start)"
    docker info >/dev/null 2>&1 || die "docker daemon unreachable — colima start, then re-run."
    RUNNING="$(docker ps --format '{{.Names}}' 2>/dev/null | grep -i sandcastle)" || RUNNING=""
    [[ -z "$RUNNING" ]] || die "a sandcastle container is running ($RUNNING) — the flip rewrites .env under any live launch. Wait for it to finish (or stop it), then re-run."
    good "docker up, no sandcastle containers running"
  else
    warn "FLIP_WIZARD_SKIP_DOCKER=1 — docker checks skipped (rehearsal mode; the preflight stage will not run)"
  fi
  pause "Preconditions met. Continue to backup?"
}
