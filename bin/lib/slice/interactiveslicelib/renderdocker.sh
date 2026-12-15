interactiveslice_render_dockerfile() {
local DF=".sandcastle/Dockerfile"
render_pipatch_assembled || die "template render failed: .sandcastle/pipatch.mjs (tui-run/src/pipatch*.mjs missing or corrupt?)"
NPM_LIST=$(printf '"%s" ' ${NPM_EXTENSIONS[@]+"${NPM_EXTENSIONS[@]}"})
NPM_LIST="$(pimirror_decorate_list "$NPM_LIST")"
info "extension list is repo-owned (NPM_EXTENSIONS in bin/init-repo.sh, ${#NPM_EXTENSIONS[@]} packages) — a host-side pi install/remove is noted at the next launch; syncing the image means editing that array + re-running this installer (rebuild)."
render_template "$DF" "$SCRIPT_DIR/lib/slice/tpl/Dockerfile.tpl" \
  "GITLEAKS_RUN=$(cat "$SCRIPT_DIR/lib/slice/tpl/gitleaks.tpl")" "RW_VERSION=$(repowise_pin)" \
  "GHFETCH_PRINTF_ARGS=$(render_printf_args "$SCRIPT_DIR/lib/slice/tpl/ghfetch.sh.tpl")" \
  "GITCRED_PRINTF_ARGS=$(render_printf_args "$SCRIPT_DIR/lib/slice/tpl/gitcred.sh.tpl")" \
  "HOLD_PRINTF_ARGS=$(render_printf_args "$SCRIPT_DIR/lib/slice/tpl/hold.sh.tpl")" "PIWORK_PRINTF_ARGS=$(render_printf_args "$SCRIPT_DIR/lib/slice/tpl/piwork.sh.tpl")" \
  "NPM_EXTENSIONS=$NPM_LIST" \
  "PI_CLI_PKG=$(pimirror_cli_pkg)" \
  "PROVIDER_KEY_NAMES=${PK_REQUIRED_LIST:-}" $(seam_dockerfile_render_values) \
  || die "template render failed: $DF (bin/lib/slice/tpl/Dockerfile.tpl missing or corrupt?)"
pimirror_stamp_append "$DF" Dockerfile.tpl "$PIMIRROR_TPL_SHA_DOCKERFILE"

interactiveslice_exclude_render_outputs "$DF"

render_entrypoint $(seam_entrypoint_render_values)
}
interactiveslice_exclude_render_outputs() {
local df="$1" gl
if git ls-files --error-unmatch "$df" >/dev/null 2>&1; then
  git rm --cached --quiet "$df"
  info "$df untracked (re-rendered from your host pi versions every provision/launch) — commit the untracking."
fi
for gl in 'Dockerfile' 'Dockerfile.afk' '.gitleaks-release-check' '.gitleaks-release-check.lock' '.gitleaks-release-check.tmp.*' '.zanity-release-check' '.zanity-release-check.tmp.*' 'esbuild-cache'; do
  grep -qxF "$gl" .sandcastle/.gitignore 2>/dev/null || printf '%s\n' "$gl" >> .sandcastle/.gitignore
done
}

interactiveslice_legacy_cleanup() {
if [[ -f .sandcastle/install-gh-cli.sh || -d .sandcastle/.cache/gh ]]; then
  rm -f .sandcastle/install-gh-cli.sh
  rm -rf .sandcastle/.cache/gh
  info "removed legacy runtime-gh artifacts (install-gh-cli.sh, .cache/gh)"
fi
if grep -q '^\.cache/$' .sandcastle/.gitignore 2>/dev/null; then
  local GITIGNORE_TMP grc=0
  GITIGNORE_TMP="$(mktemp)"
  grep -v '^\.cache/$' .sandcastle/.gitignore > "$GITIGNORE_TMP" || grc=$?
  if [[ $grc -gt 1 || ( $grc -eq 1 && ! -s "$GITIGNORE_TMP" ) ]]; then
    warn "could not rewrite .sandcastle/.gitignore without its .cache entry (rc $grc) — the stale entry stays"
    rm -f "$GITIGNORE_TMP"
  else
    mv "$GITIGNORE_TMP" .sandcastle/.gitignore
  fi
fi
if [[ -f .sandcastle/tui-tailscale.mts ]]; then
  rm -f .sandcastle/tui-tailscale.mts
  info "removed .sandcastle/tui-tailscale.mts (retired with the tailnet sandbox, #1332)"
fi
}
