
if shopt -u patsub_replacement 2>/dev/null; then :; fi

AFKSLICE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$AFKSLICE_DIR/render.sh" || return 1
source "$AFKSLICE_DIR/pimirror.sh" || return 1
source "$AFKSLICE_DIR/imagebuild.sh" || return 1
source "$AFKSLICE_DIR/secretgate.sh" || return 1
source "$AFKSLICE_DIR/shipmanifest.sh" || return 1

afkslice_write_wiring_awk() {
  mkdir -p "$AFK_TMP"
  afkslice_write_wiring_awk_prologue
  afkslice_write_wiring_awk_queue_loop
}

afkslice_write_wiring_awk_prologue() {
  cat > "$AFK_TMP/wiring.awk" <<'AFK_WIRING_PROLOGUE_EOF'
/^import \{ existsSync \} from "node:fs";$/ && !imports_done {
  print "import { existsSync, mkdirSync, readFileSync } from \"node:fs\";"
  print "import { resolve } from \"node:path\";"
  print "import { startupGuard } from \"./afklock.mjs\";"
  print "import { runQueue } from \"./afkqueue.mjs\";"
  print "import { parseEnvText, startProxyLifecycle } from \"./proxylifecycle.mjs\";"
  print "import { loadForwards, planEnv } from \"./forwards.mjs\";"
  imports_done=1
  next
}
/^delete process\.env\.GH_TOKEN;$/ && !token_done {
  print "const AFK_GH_TOKEN = process.env.GH_TOKEN ?? \"\";"
  print
  print "delete process.env.TAILSCALE_AUTHKEY;"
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
  print "if (!existsSync(\".sandcastle/.env\")) {"
  print "  console.error(\"ERROR: .sandcastle/.env missing — the names-only credential manifest is required launch input in proxy mode; run bash test/e2e/flip-wizard.sh or bin/init-repo.sh, then re-run bin/afk.sh.\");"
  print "  process.exit(1);"
  print "}"
  print "const AFK_FORWARDS = await loadForwards({ exclude: [\"TAILSCALE_AUTHKEY\"] });"
  print "const AFK_PLAN = planEnv({"
  print "  declared: Object.keys(parseEnvText(readFileSync(\".sandcastle/.env\", \"utf8\"))),"
  print "  forwards: AFK_FORWARDS,"
  print "  exclude: [\"TAILSCALE_AUTHKEY\"],"
  print "});"
  print "if (AFK_PLAN.undeclared.length) {"
  print "  console.error(\"credential-proxy: dropping \" + AFK_PLAN.undeclared.join(\", \") + \" from the injection — supplied by the store but not declared in .sandcastle/.env; add NAME= lines to the manifest or remove them from the store's forwards.env\");"
  print "}"
  print "const PROXY = await startProxyLifecycle();"
  print "const AFK_AMBIENT_SNAPSHOT = { ...process.env };"
  print "for (const name of AFK_PLAN.toDelete) delete process.env[name];"
  print "let queueResult;"
  print "try {"
  print "  mkdirSync(resolve(import.meta.dirname, \"..\", \".sandcastle\", \"outbox\"), { recursive: true });"
  print "  queueResult = await runQueue({"
  print "  repoRoot: resolve(import.meta.dirname, \"..\"),"
  print "  run,"
  inrun=1
  proxy_done=1
  next
}
inrun && /^  sandbox: docker\(\{ imageName: "[^"]+", mounts: configMounts \}\),$/ {
  img=$0
  sub(/^  sandbox: docker\(\{ imageName: "/, "", img)
  sub(/"[,] mounts: configMounts \}\),$/, "", img)
  print "  sandbox: docker({ imageName: \"" img "\", mounts: [...configMounts, { hostPath: \".sandcastle/outbox\", sandboxPath: \"/home/agent/outbox\" }], network: PROXY.network }),"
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
  print "  await PROXY.teardown();"
  print "  for (const name of AFK_PLAN.toDelete) {"
  print "    if (AFK_AMBIENT_SNAPSHOT[name] !== undefined) process.env[name] = AFK_AMBIENT_SNAPSHOT[name];"
  print "  }"
  print "}"
  print "process.exit(queueResult.exitCode);"
  inrun=0
  close_done=1
  teardown_done=1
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

AFK_MODULES_SHIPPED=(
  "afklock.mjs"
  "afksync.mjs"
  "afkqueue.mjs"
  "proxylifecycle.mjs"
  "forwards.mjs"
)

afkslice_ship_modules() {
  local mod src
  for mod in ${AFK_MODULES_SHIPPED[@]+"${AFK_MODULES_SHIPPED[@]}"}; do
    src="$SCRIPT_DIR/../.sandcastle/$mod"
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
  node "$SCRIPT_DIR/lib/nocomments.mjs" fix "$main" \
    || { rm -rf "$AFK_TMP"; die "comment-strip post-pass (#279, ADR-0016) refused $main — the generated artifact must be comment-free (rationale lives in afkslice.sh, not in the emission); resolve the refusal above, then re-run bin/init-repo.sh."; }
}

phase_afk_slice() {
  local STOCK_SC="$1" AFK_TMP="$2"
  AFK_DF=".sandcastle/Dockerfile.afk"
  render_template "$AFK_DF" "$SCRIPT_DIR/lib/tpl/Dockerfile.afk.tpl" \
    "PI_CLI_PKG=$(pimirror_cli_pkg)" \
    || die "template render failed: $AFK_DF (bin/lib/tpl/Dockerfile.afk.tpl missing or corrupt?)"
  pimirror_stamp_append "$AFK_DF" Dockerfile.afk.tpl "$PIMIRROR_TPL_SHA_DOCKERFILE_AFK"
  if git ls-files --error-unmatch "$AFK_DF" >/dev/null 2>&1; then
    git rm --cached --quiet "$AFK_DF"
    info "$AFK_DF untracked (ADR-0010: re-rendered from your host pi version every provision/launch) — commit the untracking."
  fi

  cp "$STOCK_SC/main.mts" ".sandcastle/main.mts"
  AFK_MAIN=".sandcastle/main.mts"
  awk -v model="$MODEL" -v model_ref="$MODEL_REF" -v thinking="$THINKING" -v image="$IMAGE_AFK" -v keys="$PK_REQUIRED_LIST" \
    -f "$SCRIPT_DIR/lib/parameterize.awk" "$AFK_MAIN" > "$AFK_MAIN.new" || { rm -rf "$AFK_TMP" "$AFK_MAIN.new"; die "parameterization pass (spec §4 items 1–6) failed — stock main.mts shape unexpected."; }
  mv "$AFK_MAIN.new" "$AFK_MAIN"

  afkslice_write_wiring_awk
  awk -f "$AFK_TMP/wiring.awk" "$AFK_MAIN" > "$AFK_MAIN.new" \
    || { rm -rf "$AFK_TMP" "$AFK_MAIN.new"; die "wiring pass (#260/#189) failed — post-parameterization main.mts shape unexpected. Check the stock template's shape, then re-run bin/init-repo.sh."; }
  mv "$AFK_MAIN.new" "$AFK_MAIN"

  afkslice_strip_comments "$AFK_MAIN"

  node --experimental-strip-types --check "$AFK_MAIN" \
    || { rm -rf "$AFK_TMP"; die "parameterized main.mts does not parse — refusing."; }
  AFK_GUARD_PATS=()
  for GK in $PK_REQUIRED_LIST GH_TOKEN TAILSCALE_AUTHKEY; do AFK_GUARD_PATS+=("delete process.env.$GK"); done
  for PAT in "queueResult = await runQueue({" "const AFK_AGENT = pi(" \
             "maxIterations: 20" \
             "await startupGuard(" \
             "ghToken: AFK_GH_TOKEN," \
             "env: AFK_PLAN.forwarded," \
             'const AFK_GH_TOKEN = process.env.GH_TOKEN ?? "";' \
             'import { runQueue } from "./afkqueue.mjs";' \
             'import { parseEnvText, startProxyLifecycle } from "./proxylifecycle.mjs";' \
             'import { loadForwards, planEnv } from "./forwards.mjs";' \
             'const AFK_FORWARDS = await loadForwards({ exclude: ["TAILSCALE_AUTHKEY"] });' \
             "const PROXY = await startProxyLifecycle();" \
             'if (!existsSync(".sandcastle/.env")) {' \
             "const AFK_PLAN = planEnv({" \
             "const AFK_AMBIENT_SNAPSHOT = { ...process.env };" \
             "for (const name of AFK_PLAN.toDelete) delete process.env[name];" \
             "network: PROXY.network" \
             'sandboxPath: "/home/agent/outbox"' \
             'mkdirSync(resolve(import.meta.dirname, "..", ".sandcastle", "outbox"), { recursive: true });' \
             'import { existsSync, mkdirSync, readFileSync } from "node:fs";' \
             "} finally {" \
             "await PROXY.teardown();" \
             "process.exit(queueResult.exitCode);" \
             "imageName: \"$IMAGE_AFK\", mounts: [...configMounts" "pi(\"$MODEL_REF:$THINKING\")" \
             'if (!existsSync(".sandcastle/models.json"))' \
             ${AFK_GUARD_PATS[@]+"${AFK_GUARD_PATS[@]}"}; do
    grep -qF "$PAT" "$AFK_MAIN" || { rm -rf "$AFK_TMP"; die "pass verification failed: missing '$PAT' in main.mts"; }
  done

  mkdir -p bin
  shipmanifest_ship "$SCRIPT_DIR"
  afkslice_ship_modules
  afkslice_verify_main_imports
  secret_literal_gate "$AFK_DF" "$AFK_MAIN" .sandcastle/afklock.mjs .sandcastle/afksync.mjs .sandcastle/afkqueue.mjs .sandcastle/proxylifecycle.mjs .sandcastle/prompt.md

  [[ -f .sandcastle/prompt.md ]] || cp "$STOCK_SC/prompt.md" .sandcastle/prompt.md
  if [[ -f "$STOCK_SC/SETUP_ISSUE_TRACKER.md" && ! -f .sandcastle/SETUP_ISSUE_TRACKER.md ]]; then
    cp "$STOCK_SC/SETUP_ISSUE_TRACKER.md" .sandcastle/SETUP_ISSUE_TRACKER.md
  fi
  for gl in 'logs' 'worktrees' 'outbox'; do
    grep -qxF "$gl" .sandcastle/.gitignore 2>/dev/null || printf '%s\n' "$gl" >> .sandcastle/.gitignore
  done
  rm -rf "$AFK_TMP"

  afkslice_ensure_sandcastle_label "$TRACKER"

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

  ROOT_DI_NEW=0
  [[ -f .dockerignore ]] || ROOT_DI_NEW=1
  ensure_dockerignore .dockerignore $(dockerignore_entries root)
  if [[ "$ROOT_DI_NEW" -eq 1 ]]; then
    info "created .dockerignore (repo-root build context for Dockerfile.afk) — commit it"
  fi

  render_entrypoint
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
