step "1/6 fixture + throwaway HOME (fake pi provider config, generated key material)"
mkdir -p "$FIXTURE" "$SMOKE_HOME/.pi/agent"
git -C "$FIXTURE" init -q -b main

cat > "$SMOKE_HOME/.pi/agent/models.json" <<'JSON'
{
  "providers": {
    "greenpt": {
      "baseUrl": "https://api.greenpt.invalid/v1",
      "apiKey": "${GREENPT_API_KEY}",
      "models": [{ "id": "glm-5.3-flash" }]
    }
  }
}
JSON
cat > "$SMOKE_HOME/.pi/agent/settings.json" <<'JSON'
{
  "defaultProvider": "greenpt",
  "defaultModel": "glm-5.3-flash"
}
JSON
git config --file "$SMOKE_HOME/.gitconfig" user.email e2e-smoke@example.invalid
git config --file "$SMOKE_HOME/.gitconfig" user.name "E2E Smoke"

E2E_KEY="$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
E2E_TOKEN="$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
mkdir -p "$FIXTURE/.sandcastle"
umask 077
printf 'GREENPT_API_KEY=%s\nGH_TOKEN=%s\n' "$E2E_KEY" "$E2E_TOKEN" > "$FIXTURE/.sandcastle/.env"
umask 022

step "2/6 bin/init-repo.sh full provisioning (both image builds — minutes on first run)"
REAL_DOCKER_CONFIG="${DOCKER_CONFIG:-$HOME/.docker}"
PROVISION_LOG="$WORK/provision.log"
if ! DOCKER_CONFIG="$REAL_DOCKER_CONFIG" HOME="$SMOKE_HOME" bash "$INSTALLER" "$FIXTURE" >"$PROVISION_LOG" 2>&1; then
  if [[ -r "$PROVISION_LOG" ]]; then tail -n 40 "$PROVISION_LOG" >&2; fi
  fail "provisioning failed — full log: $PROVISION_LOG"
fi

EXT_LINE=""
if [[ -r "$PROVISION_LOG" ]]; then
  EXT_LINE="$(awk 'match($0, /extensions verified in image .*/) { line = substr($0, RSTART) } END { print line }' "$PROVISION_LOG")"
fi
[[ -n "$EXT_LINE" ]] || fail "provision.log has no 'extensions verified in image (...)' line — the in-image extension probe never reported; provisioning success is not proof the probe counted the provisioned set, the count line is the only direct signal. Full log: $PROVISION_LOG"
case "$EXT_LINE" in
  *"4 repo-owned extensions + 0 loose items,"*) ;;
  *) fail "the verified count is not '4 repo-owned extensions + 0 loose items' ('$EXT_LINE') — the four repo-owned extensions (herdr fork, skill-tool shim, prompt-history.ts, subagent/) are provisioned from the installer checkout and probed in-image (#374), so a smaller count means the provision-to-probe chain (provision helpers, Dockerfile COPY, presence filter) dropped an item and the probe passed vacuously (#323's window); LOOSE_EXTENSIONS is empty in production (#374), so any loose count above 0 means a seeded host leaked in." ;;
esac
step "    $EXT_LINE"

for artifact in bin/tui.sh bin/afk.sh .sandcastle/Dockerfile .sandcastle/Dockerfile.afk \
  .sandcastle/main.mts .sandcastle/tui.mts .sandcastle/entrypoint.sh .sandcastle/models.json \
  .sandcastle/afklock.mjs .sandcastle/afksync.mjs \
  .sandcastle/SETUP_ISSUE_TRACKER.md package.json; do
  [[ -f "$FIXTURE/$artifact" ]] || fail "provisioning artifact missing: $artifact"
done
[[ -f "$FIXTURE/.sandcastle/.env" ]] || fail ".env missing after provisioning (a pre-existing .env is the user's file — the installer must leave it byte-untouched, #357)"
[[ ! -f "$FIXTURE/.sandcastle/.env.example" ]] || fail ".sandcastle/.env.example exists after provisioning — the installer must never write a credential file (#357: deleted outright; the credential-proxy store is the one source)"
grep -q 'no credential-proxy store at' "$PROVISION_LOG" \
  || fail "the installer's key gate did not report the store-absent posture — provisioning must warn-and-continue without a store (#357: fail-open provision), not silently skip the gate"
step "    artifacts present (launchers, both Dockerfiles, runner files, staged models.json); key gate warned store-absent and provisioning continued; no .env.example written"
