afkslice_write_wiring_awk() {
  mkdir -p "$AFK_TMP"
  afkslice_write_wiring_awk_prologue
  afkslice_write_wiring_awk_queue_open
  afkslice_write_wiring_awk_queue_rules
  afkslice_write_wiring_awk_queue_end
}

afkslice_write_wiring_awk_prologue() {
  cat > "$AFK_TMP/wiring.awk" <<'AFK_WIRING_PROLOGUE_EOF'
/^import \{ existsSync \} from "node:fs";$/ && !imports_done {
  print "import { existsSync, mkdirSync } from \"node:fs\";"
  print "import { join, resolve } from \"node:path\";"
  print "import { startupGuard } from \"./afklock.mjs\";"
  print "import { runQueue } from \"./afkqueue.mjs\";"
  print "import { humanOnlySandbox } from \"./humanonlymounts.mjs\";"
  print "import { DEFAULT_STORE_DIR, startProxyLifecycle } from \"./proxylifecycle/proxylifecycle.mjs\";"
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

afkslice_write_wiring_awk_queue_open() {
  cat >> "$AFK_TMP/wiring.awk" <<'AFK_WIRING_OPEN_EOF'
/^const runResult = await run\(\{$/ && !run_done {
  run_done=1
  print "const AFK_FORWARDS = await loadForwards({ exclude: " excl_js " });"
  print "if (!Object.keys(AFK_FORWARDS).length) {"
  print "  console.error(\"ERROR: no forwards in the credential-proxy store (\" + join(process.env.RPI_PROXY_STORE_DIR ?? DEFAULT_STORE_DIR, \"forwards.env\") + \") — the store is the one credential source; run bin/bootstrap-store.sh (fresh host) or bin/migrate-proxy-stage1.sh (an old .sandcastle/.env), then re-run bin/afk.sh.\");"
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
AFK_WIRING_OPEN_EOF
}

afkslice_write_wiring_awk_queue_rules() {
  cat >> "$AFK_TMP/wiring.awk" <<'AFK_WIRING_RULES_EOF'
inrun && /^  sandbox: docker\(\{ imageName: "[^"]+", mounts: configMounts \}\),$/ {
  img=$0
  sub(/^  sandbox: docker\(\{ imageName: "/, "", img)
  sub(/"[,] mounts: configMounts \}\),$/, "", img)
  print "  sandbox: humanOnlySandbox({ docker, tree: resolve(import.meta.dirname, \"..\"), imageName: \"" img "\", mounts: [...configMounts, { hostPath: \"" outbox_rel "\", sandboxPath: \"" outbox_target "\" }], network: PROXY.network }),"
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
  print "  maxIterations: 10,"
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
inrun && /^  maxIterations: 10,$/ { next }
inrun { print; next }
{ print }
AFK_WIRING_RULES_EOF
}

afkslice_write_wiring_awk_queue_end() {
  cat >> "$AFK_TMP/wiring.awk" <<'AFK_WIRING_END_EOF'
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
AFK_WIRING_END_EOF
}
