
if shopt -u patsub_replacement 2>/dev/null; then :; fi

AFKSLICE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$AFKSLICE_DIR/render.sh" || return 1
source "$AFKSLICE_DIR/pimirror.sh" || return 1
source "$AFKSLICE_DIR/imagebuild.sh" || return 1
source "$AFKSLICE_DIR/secretgate.sh" || return 1
source "$AFKSLICE_DIR/seamcontract.sh" || return 1
source "$AFKSLICE_DIR/shipmanifest.sh" || return 1

afkslice_write_wiring_awk() {
  mkdir -p "$AFK_TMP"
  afkslice_write_wiring_awk_prologue
  afkslice_write_wiring_awk_queue_loop
}

afkslice_write_wiring_awk_prologue() {
  cat > "$AFK_TMP/wiring.awk" <<'AFK_WIRING_PROLOGUE_EOF'
/^import \{ existsSync \} from "node:fs";$/ && !imports_done {
  print "import { existsSync, mkdirSync } from \"node:fs\";"
  print "import { join, resolve } from \"node:path\";"
  print "import { startupGuard } from \"./afklock.mjs\";"
  print "import { runQueue } from \"./afkqueue.mjs\";"
  print "import { DEFAULT_STORE_DIR, startProxyLifecycle } from \"./proxylifecycle.mjs\";"
  print "import { loadForwards, planEnv } from \"./forwards.mjs\";"
  print "import { startVmGuard } from \"./vmguard.mjs\";"
  imports_done=1
  next
}
/^delete process\.env\.GH_TOKEN;$/ && !token_done {
  print "const AFK_GH_TOKEN = process.env.GH_TOKEN ?? \"\";"
  print
  nx = split(excl_fwd, xf, " ")
  for (xi = 1; xi <= nx; xi++) print "delete process.env." xf[xi] ";"
  token_done=1
  next
}
/^\/\/ Blank template: customize this to build your own orchestration\.$/ && !guard_done {
  print "await startupGuard({ repoRoot: resolve(import.meta.dirname, \"..\") });"
  print ""
  guard_done=1
  print
  next
}
AFK_WIRING_PROLOGUE_EOF
}

afkslice_write_wiring_awk_queue_loop() {
  cat >> "$AFK_TMP/wiring.awk" <<'AFK_WIRING_LOOP_EOF'
/^const runResult = await run\(\{$/ && !run_done {
  run_done=1
  print "const AFK_FORWARDS = await loadForwards({ exclude: " excl_js " });"
  print "if (!Object.keys(AFK_FORWARDS).length) {"
  print "  console.error(\"ERROR: no forwards in the credential-proxy store (\" + join(process.env.RPI_PROXY_STORE_DIR ?? DEFAULT_STORE_DIR, \"forwards.env\") + \") — the store is the one credential source (ADR-0020); run bin/bootstrap-store.sh (fresh host) or bin/migrate-proxy-stage1.sh (an old .sandcastle/.env), then re-run bin/afk.sh.\");"
  print "  process.exit(1);"
  print "}"
  print "const AFK_PLAN = planEnv({"
  print "  declared: Object.keys(AFK_FORWARDS),"
  print "  forwards: AFK_FORWARDS,"
  print "  exclude: " excl_js ","
  print "});"
  print "const PROXY = await startProxyLifecycle();"
  print "const VMGUARD_LOG = join(import.meta.dirname, \"logs\", \"vmguard.log\");"
  print "const vmGuard = startVmGuard({"
  print "  network: PROXY.network,"
  print "  logPath: VMGUARD_LOG,"
  print "  warn: (line: string) => console.error(`WARNING: ${line}`),"
  print "});"
  print "const AFK_AMBIENT_SNAPSHOT = { ...process.env };"
  print "for (const name of AFK_PLAN.toDelete) delete process.env[name];"
  print "let queueResult;"
  print "try {"
  no = split(outbox_rel, ob, "/")
  mkargs = ""
  for (oi = 1; oi <= no; oi++) mkargs = mkargs (oi > 1 ? ", " : "") "\"" ob[oi] "\""
  print "  mkdirSync(resolve(import.meta.dirname, \"..\", " mkargs "), { recursive: true });"
  print "  queueResult = await runQueue({"
  print "  repoRoot: resolve(import.meta.dirname, \"..\"),"
  print "  run,"
  inrun=1
  proxy_done=1
  vmguard_start=1
  next
}
inrun && /^  sandbox: docker\(\{ imageName: "[^"]+", mounts: configMounts \}\),$/ {
  img=$0
  sub(/^  sandbox: docker\(\{ imageName: "/, "", img)
  sub(/"[,] mounts: configMounts \}\),$/, "", img)
  print "  sandbox: docker({ imageName: \"" img "\", mounts: [...configMounts, { hostPath: \"" outbox_rel "\", sandboxPath: \"" outbox_target "\" }], network: PROXY.network }),"
  net_done=1
  next
}
inrun && /^  branchStrategy: \{ type: "merge-to-head" \},$/ {
  branch_done=1
  next
}
inrun && /^  promptFile: "\.\/\.sandcastle\/prompt\.md",$/ {
  promptfile_done=1
  next
}
inrun && /^\}\);$/ {
  print "  maxIterations: 20,"
  print "  ghToken: AFK_GH_TOKEN,"
  print "  env: AFK_PLAN.forwarded,"
  print "  });"
  print "} finally {"
  print "  vmGuard.stop();"
  print "  await PROXY.teardown();"
  print "  for (const name of AFK_PLAN.toDelete) {"
  print "    if (AFK_AMBIENT_SNAPSHOT[name] !== undefined) process.env[name] = AFK_AMBIENT_SNAPSHOT[name];"
  print "  }"
  print "}"
  print "process.exit(queueResult.exitCode);"
  inrun=0
  close_done=1
  teardown_done=1
  vmguard_stop=1
  next
}
inrun && /^  maxIterations: 20,$/ { next }
inrun { print; next }
{ print }
END {
  missing = ""
  if (!imports_done) missing = missing " imports"
  if (!token_done) missing = missing " GH_TOKEN-capture"
  if (!guard_done) missing = missing " startupGuard"
  if (!run_done) missing = missing " run-line"
  if (!proxy_done) missing = missing " proxy-start"
  if (!net_done) missing = missing " sandbox-network"
  if (!branch_done) missing = missing " branchStrategy"
  if (!promptfile_done) missing = missing " promptFile"
  if (!close_done) missing = missing " run-close"
  if (!teardown_done) missing = missing " proxy-teardown"
  if (!vmguard_start) missing = missing " vmguard-start"
  if (!vmguard_stop) missing = missing " vmguard-stop"
  if (missing != "") {
    print "wiring pass incomplete — post-parameterization main.mts shape drifted; anchors missing:" missing > "/dev/stderr"
    exit 3
  }
}
AFK_WIRING_AWK_EOF
AFK_WIRING_LOOP_EOF
}

afkslice_ensure_sandcastle_label() {
  local tracker="${1:-}" lbl_err
  [[ "$tracker" == "github-issues" ]] || return 0
  if gh api "repos/{owner}/{repo}/labels/Sandcastle" >/dev/null 2>&1; then
    info "GitHub label 'Sandcastle' already exists"
  elif lbl_err="$(gh label create "Sandcastle" --description "Issues for Sandcastle to work on" --color "F9A825" 2>&1)"; then
    info "created GitHub label 'Sandcastle' (the AFK issue commands filter on it)"
  else
    warn "could not create GitHub label 'Sandcastle': $lbl_err"
    warn "create it manually (Issues → Labels, name 'Sandcastle', color F9A825) or the AFK loop finds no issues; if GH_TOKEN is exported in this shell it overrides keyring auth — check with: env -u GH_TOKEN gh label list"
  fi
}

afkslice_ship_modules() {
  local mod src srcroot
  for mod in ${AFK_MODULES_SHIPPED[@]+"${AFK_MODULES_SHIPPED[@]}"}; do
    srcroot="$(shipmanifest_afk_source "$mod")"
    src="$SCRIPT_DIR/../$srcroot/src/$mod"
    if [[ ! -f "$src" ]]; then
      die "the installer checkout has no AFK runtime module to provision: $src is missing.
    .sandcastle/$mod is imported by the generated main.mts (#218) — without it
    the first AFK run dies ERR_MODULE_NOT_FOUND before pi even starts. Restore
    the tracked file in the installer checkout, then re-run bin/init-repo.sh."
    fi
    [[ "$src" -ef ".sandcastle/$mod" ]] || cp "$src" ".sandcastle/$mod"
  done
}

afkslice_verify_main_imports() {
  local main="${1:-${AFK_MAIN:-.sandcastle/main.mts}}" spec rel
  [[ -f "$main" ]] || die "provisioning incomplete: $main missing after the run (bug in bin/init-repo.sh — please report) — re-run bin/init-repo.sh."
  while IFS= read -r spec; do
    [[ -n "$spec" ]] || continue
    rel="${spec#./}"
    if [[ ! -f ".sandcastle/$rel" ]]; then
      die "provisioning incomplete: $main imports \"$spec\" but .sandcastle/$rel is missing after the run — re-run bin/init-repo.sh to provision."
    fi
  done < <(grep -E "^[[:space:]]*(import|export)[[:space:]]|from[[:space:]]+[\"']" "$main" \
           | grep -oE "['\"]\.\.?/[^'\"]*['\"]" | tr -d "\"'" | sort -u)
}

afkslice_strip_comments() {
  local main="$1"
  node "$SCRIPT_DIR/../comment-gate/src/nocomments.mjs" fix "$main" \
    || { rm -rf "$AFK_TMP"; die "comment-strip post-pass (#279, ADR-0016) refused $main — the generated artifact must be comment-free (rationale lives in afkslice.sh, not in the emission); resolve the refusal above, then re-run bin/init-repo.sh."; }
}

afkslice_verify_main_pins() {
  local main="$1"
  AFK_GUARD_PATS=()
  for GK in $PK_REQUIRED_LIST GH_TOKEN $AFK_EXCL_FWD; do AFK_GUARD_PATS+=("delete process.env.$GK"); done
  for PAT in "queueResult = await runQueue({" "const AFK_AGENT = pi(" \
             "maxIterations: 20" \
             "await startupGuard(" \
             "ghToken: AFK_GH_TOKEN," \
             "env: AFK_PLAN.forwarded," \
             'const AFK_GH_TOKEN = process.env.GH_TOKEN ?? "";' \
             'import { runQueue } from "./afkqueue.mjs";' \
             'import { DEFAULT_STORE_DIR, startProxyLifecycle } from "./proxylifecycle.mjs";' \
             'import { loadForwards, planEnv } from "./forwards.mjs";' \
             'const AFK_FORWARDS = await loadForwards({ exclude: '"$AFK_EXCL_JS"' });' \
             "const PROXY = await startProxyLifecycle();" \
             'if (!Object.keys(AFK_FORWARDS).length) {' \
             "const AFK_PLAN = planEnv({" \
             "const AFK_AMBIENT_SNAPSHOT = { ...process.env };" \
             "for (const name of AFK_PLAN.toDelete) delete process.env[name];" \
             "network: PROXY.network" \
             'sandboxPath: "'"$(seam_outbox_target)"'"' \
             "mkdirSync(resolve(import.meta.dirname, \"..\", $AFK_OUTBOX_MKARGS), { recursive: true });" \
             'import { existsSync, mkdirSync } from "node:fs";' \
             "} finally {" \
             "await PROXY.teardown();" \
             "vmGuard.stop();" \
             'import { startVmGuard } from "./vmguard.mjs";' \
             'const VMGUARD_LOG = join(import.meta.dirname, "logs", "vmguard.log");' \
             "const vmGuard = startVmGuard({" \
             "logPath: VMGUARD_LOG," \
             "process.exit(queueResult.exitCode);" \
             "imageName: \"$IMAGE_AFK\", mounts: [...configMounts" "pi(\"$MODEL_REF:$THINKING\")" \
             'if (!existsSync("'"$(seam_models_host_rel)"'"))' \
             ${AFK_GUARD_PATS[@]+"${AFK_GUARD_PATS[@]}"}; do
    grep -qF "$PAT" "$main" || { rm -rf "$AFK_TMP"; die "pass verification failed: missing '$PAT' in main.mts"; }
  done
}

afkslice_render_dockerfile() {
  AFK_DF=".sandcastle/Dockerfile.afk"
  render_template "$AFK_DF" "$SCRIPT_DIR/lib/tpl/Dockerfile.afk.tpl" \
    "PI_CLI_PKG=$(pimirror_cli_pkg)" \
    "GHFETCH_PRINTF_ARGS=$(render_ghfetch_args "$SCRIPT_DIR/lib/tpl/ghfetch.sh.tpl")" \
    "FRONTEND_BAKE=$(frontend_bake_stage)" $(seam_dockerfile_render_values) \
    || die "template render failed: $AFK_DF (bin/lib/tpl/Dockerfile.afk.tpl missing or corrupt?)"
  pimirror_stamp_append "$AFK_DF" Dockerfile.afk.tpl "$PIMIRROR_TPL_SHA_DOCKERFILE_AFK"
  if git ls-files --error-unmatch "$AFK_DF" >/dev/null 2>&1; then
    git rm --cached --quiet "$AFK_DF"
    info "$AFK_DF untracked (ADR-0010: re-rendered from your host pi version every provision/launch) — commit the untracking."
  fi
}

afkslice_parameterize_main() {
  cp "$1/main.mts" ".sandcastle/main.mts"
  AFK_MAIN=".sandcastle/main.mts"
  awk -v model="$MODEL" -v model_ref="$MODEL_REF" -v thinking="$THINKING" -v image="$IMAGE_AFK" -v keys="$PK_REQUIRED_LIST" \
    -v models_rel="$(seam_models_host_rel)" -v advisor_rel="$(seam_advisor_host_rel)" -v stage_dir="$(seam_config_stage)" \
    -f "$SCRIPT_DIR/lib/parameterize.awk" "$AFK_MAIN" > "$AFK_MAIN.new" || { rm -rf "$2" "$AFK_MAIN.new"; die "parameterization pass (spec §4 items 1–6) failed — stock main.mts shape unexpected."; }
  mv "$AFK_MAIN.new" "$AFK_MAIN"
}

afkslice_wire_main() {
  AFK_EXCL_FWD="$(seam_afk_excluded_forwards)"
  AFK_EXCL_JS="[$(printf '%s' "$AFK_EXCL_FWD" | sed 's/[^ ]*/"&"/g; s/ /, /g')]"
  AFK_OUTBOX_REL="$(seam_outbox_host_rel)"
  AFK_OUTBOX_MKARGS="\"$(printf '%s' "$AFK_OUTBOX_REL" | sed 's|/|", "|g')\""
  afkslice_write_wiring_awk
  awk -v excl_fwd="$AFK_EXCL_FWD" -v excl_js="$AFK_EXCL_JS" \
    -v outbox_rel="$AFK_OUTBOX_REL" -v outbox_target="$(seam_outbox_target)" \
    -f "$1/wiring.awk" "$AFK_MAIN" > "$AFK_MAIN.new" \
    || { rm -rf "$1" "$AFK_MAIN.new"; die "wiring pass (#260/#189) failed — post-parameterization main.mts shape unexpected. Check the stock template's shape, then re-run bin/init-repo.sh."; }
  mv "$AFK_MAIN.new" "$AFK_MAIN"

  afkslice_strip_comments "$AFK_MAIN"

  node --experimental-strip-types --check "$AFK_MAIN" \
    || { rm -rf "$1"; die "parameterized main.mts does not parse — refusing."; }
}

afkslice_ship_and_gate() {
  afkslice_verify_main_pins "$AFK_MAIN"
  mkdir -p bin
  shipmanifest_ship "$SCRIPT_DIR"
  afkslice_ship_modules
  afkslice_verify_main_imports
  secret_literal_gate "$AFK_DF" "$AFK_MAIN" .sandcastle/afklock.mjs .sandcastle/afksync.mjs .sandcastle/afkqueue.mjs .sandcastle/proxylifecycle.mjs .sandcastle/vmguard.mjs .sandcastle/diffcov.mjs .sandcastle/prompt.md
}

afkslice_stage_extras() {
  local STOCK_SC="$1" gl
  [[ -f .sandcastle/prompt.md ]] || cp "$STOCK_SC/prompt.md" .sandcastle/prompt.md
  if [[ -f "$STOCK_SC/SETUP_ISSUE_TRACKER.md" && ! -f .sandcastle/SETUP_ISSUE_TRACKER.md ]]; then
    cp "$STOCK_SC/SETUP_ISSUE_TRACKER.md" .sandcastle/SETUP_ISSUE_TRACKER.md
  fi
  for gl in 'logs' 'worktrees' 'outbox' '.gitleaks-release-check' '.gitleaks-release-check.lock' '.gitleaks-release-check.tmp.*'; do
    grep -qxF "$gl" .sandcastle/.gitignore 2>/dev/null || printf '%s\n' "$gl" >> .sandcastle/.gitignore
  done
  rm -rf "$2"

  afkslice_ensure_sandcastle_label "$TRACKER"
}

afkslice_add_npm_scripts() {
  node -e '
    const fs = require("fs");
    const p = JSON.parse(fs.readFileSync("package.json", "utf8"));
    p.scripts = p.scripts || {};
    let changed = false;
    if (!p.scripts.sandcastle) {
      p.scripts.sandcastle = "npx tsx .sandcastle/main.mts";
      changed = true;
      console.log("added npm script: sandcastle");
    }
    if (!p.scripts.afk) {
      p.scripts.afk = "bin/afk.sh";
      changed = true;
      console.log("added npm script: afk");
    }
    if (changed) fs.writeFileSync("package.json", JSON.stringify(p, null, 2) + "\n");
  '
}

afkslice_ensure_root_dockerignore() {
  ROOT_DI_NEW=0
  [[ -f .dockerignore ]] || ROOT_DI_NEW=1
  ensure_dockerignore .dockerignore $(dockerignore_entries root)
  if [[ "$ROOT_DI_NEW" -eq 1 ]]; then
    info "created .dockerignore (repo-root build context for Dockerfile.afk) — commit it"
  fi
}

afkslice_decide_build() {
  render_entrypoint $(seam_entrypoint_render_values)
  HASH_FILE_AFK=".sandcastle/.image-build-hash-afk"
  IMAGE_HASH_AFK="$(image_hash_compute "$AFK_DF" .sandcastle/entrypoint.sh)" \
    || die "AFK image hash compute failed on $AFK_DF + .sandcastle/entrypoint.sh — cannot decide rebuild freshness; re-run bin/init-repo.sh"
  PISTATE_AFK=".sandcastle/.pi-state-afk"
  AFK_INPUTS_CHANGED=0
  [[ -f "$HASH_FILE_AFK" && "$(cat "$HASH_FILE_AFK" 2>/dev/null)" != "$IMAGE_HASH_AFK" ]] && AFK_INPUTS_CHANGED=1
  if [[ "$SKIP_BUILD" -eq 1 ]]; then
    if docker image inspect "$IMAGE_AFK" >/dev/null 2>&1; then
      info "--skip-build: image $IMAGE_AFK exists — skipping build."
      if [[ "$AFK_INPUTS_CHANGED" -eq 1 ]]; then
        warn "Dockerfile.afk/entrypoint.sh changed but --skip-build is set — bin/afk.sh rebuilds before the next AFK run."
      fi
    else
      warn "--skip-build is set and the AFK image $IMAGE_AFK does not exist yet — bin/afk.sh builds it on first launch (build-if-needed), or build now with:
  npx @ai-hero/sandcastle docker build-image --dockerfile .sandcastle/Dockerfile.afk --image-name $IMAGE_AFK"
    fi
  else
    IMAGE_SMOKE=image_smoke_afk image_ensure "$IMAGE_AFK" "$AFK_DF" .sandcastle/entrypoint.sh "$HASH_FILE_AFK" "$PISTATE_AFK" 0
  fi
}

phase_afk_slice() {
  local STOCK_SC="$1" AFK_TMP="$2"
  afkslice_render_dockerfile
  afkslice_parameterize_main "$STOCK_SC" "$AFK_TMP"
  afkslice_wire_main "$AFK_TMP"
  afkslice_ship_and_gate
  afkslice_stage_extras "$STOCK_SC" "$AFK_TMP"
  afkslice_add_npm_scripts
  afkslice_ensure_root_dockerignore
  afkslice_decide_build
}
