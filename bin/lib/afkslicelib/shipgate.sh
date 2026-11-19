afkslice_ship_modules() {
  local mod src
  for mod in ${AFK_MODULES_SHIPPED[@]+"${AFK_MODULES_SHIPPED[@]}"}; do
    src="$SCRIPT_DIR/../$(shipmanifest_afk_source "$mod")/src/$mod"
    if [[ ! -f "$src" ]]; then
      die "the installer checkout has no AFK runtime module to provision: $src is missing.
    .sandcastle/$mod is imported by the generated main.mts (#218) — without it
    the first AFK run dies ERR_MODULE_NOT_FOUND before pi even starts. Restore
    the tracked file in the installer checkout, then re-run bin/init-repo.sh."
    fi
    mkdir -p ".sandcastle/$(dirname "$mod")"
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
    || { rm -rf "$AFK_TMP"; die "comment-strip post-pass (#279) refused $main — the generated artifact must be comment-free (rationale lives in afkslice.sh, not in the emission); resolve the refusal above, then re-run bin/init-repo.sh."; }
}

afkslice_verify_main_pins() {
  local main="$1"
  AFK_GUARD_PATS=()
  for GK in $PK_REQUIRED_LIST GH_TOKEN $AFK_EXCL_FWD; do AFK_GUARD_PATS+=("delete process.env.$GK"); done
  for PAT in "queueResult = await runQueue({" "const AFK_AGENT = pi(" \
             "maxIterations: 10" \
             "await startupGuard(" \
             "ghToken: AFK_GH_TOKEN," \
             "env: AFK_PLAN.forwarded," \
             'const AFK_GH_TOKEN = process.env.GH_TOKEN ?? "";' \
             'import { runQueue } from "./afkqueue.mjs";' \
             'import { humanOnlySandbox } from "./humanonlymounts.mjs";' \
             'import { DEFAULT_STORE_DIR, startProxyLifecycle } from "./proxylifecycle/proxylifecycle.mjs";' \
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
             "imageName: \"$IMAGE_AFK\", mounts: [...configMounts" \
             "sandbox: humanOnlySandbox({ docker, tree: resolve(import.meta.dirname," "pi(process.env.AFK_MODEL || \"$MODEL_REF:$THINKING\")" \
             'if (!existsSync("'"$(seam_models_host_rel)"'"))' \
             ${AFK_GUARD_PATS[@]+"${AFK_GUARD_PATS[@]}"}; do
    grep -qF "$PAT" "$main" || { rm -rf "$AFK_TMP"; die "pass verification failed: missing '$PAT' in main.mts"; }
  done
}

afkslice_gate_paths() {
  local entries name
  entries="$(shipmanifest_afk_entries)" || die "secret-literal gate: shipmanifest_afk_entries failed, so no shipped module list to scan — refusing the build."
  [[ -n "$entries" ]] || die "secret-literal gate: shipmanifest_afk_entries answered empty, so the gate would scan no shipped module — refusing the build."
  while IFS= read -r name; do
    printf '.sandcastle/%s\n' "$name"
  done <<< "$entries"
  printf '.sandcastle/prompt.md\n'
}

afkslice_ship_and_gate() {
  local gate_out gate_path
  local -a gate_paths=()
  afkslice_verify_main_pins "$AFK_MAIN"
  mkdir -p bin
  shipmanifest_ship "$SCRIPT_DIR"
  afkslice_ship_modules
  afkslice_verify_main_imports
  gate_out="$(afkslice_gate_paths)" || die "secret-literal gate: could not derive the scanned file list — refusing the build."
  while IFS= read -r gate_path; do gate_paths+=("$gate_path"); done <<< "$gate_out"
  secret_literal_gate "$AFK_DF" "$AFK_MAIN" "${gate_paths[@]}"
}
