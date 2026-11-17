phase_repo_deps() {
errtrap_phase "repo dependencies"
info "Ensuring npm package.json + devDependencies ($REPO)…"
if [[ ! -f package.json ]]; then
  npm init -y >/dev/null
  npm pkg set private=true
  info "created package.json (private)"
fi
if [[ -d node_modules/@ai-hero/sandcastle && -d node_modules/tsx && -d node_modules/zod ]]; then
  SC_VER="$(node -p "require('./node_modules/@ai-hero/sandcastle/package.json').version" 2>/dev/null || echo '?')"
  info "devDependencies already present (@ai-hero/sandcastle ${SC_VER})"
else
  info "installing devDependencies: @ai-hero/sandcastle tsx zod …"
  bash "$SCRIPT_DIR/lib/safeinstall.sh" host install --save-dev @ai-hero/sandcastle tsx zod
fi
nd_require_host_platform node_modules "$(node -p 'process.platform + "-" + process.arch' 2>/dev/null || echo unknown)" bin/init-repo.sh
}
