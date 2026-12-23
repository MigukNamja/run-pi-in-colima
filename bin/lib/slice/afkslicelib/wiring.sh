afkslice_main_literals() {
  cat <<'AFK_MAIN_LITERALS_EOF'
imp_fs	import { existsSync, mkdirSync } from "node:fs";
imp_path	import { join, resolve } from "node:path";
imp_guard	import { startupGuard } from "./afklock.mjs";
imp_queue	import { runQueue } from "./afkqueue.mjs";
imp_sandbox	import { humanOnlySandbox } from "./humanonlymounts.mjs";
imp_proxy	import { DEFAULT_STORE_DIR, startProxyLifecycle } from "./proxylifecycle/proxylifecycle.mjs";
imp_fwd	import { loadForwards, planEnv } from "./forwards.mjs";
imp_vm	import { startVmGuard } from "./vmguard.mjs";
gh_token	const AFK_GH_TOKEN = process.env.GH_TOKEN ?? "";
guard	await startupGuard({ repoRoot: resolve(import.meta.dirname, "..") });
forwards	const AFK_FORWARDS = await loadForwards({ exclude: @EXCL_JS@ });
noforwards	if (!Object.keys(AFK_FORWARDS).length) {
plan	const AFK_PLAN = planEnv({
proxy	const PROXY = await startProxyLifecycle(process.env.AFK_INTERNAL_NETWORK === "0" ? {} : { internalNetwork: true, egressProbe: { image: "@IMAGE@", log: console.log } });
vmlog	const VMGUARD_LOG = join(import.meta.dirname, "logs", "vmguard.log");
vmopen	  vmGuard = startVmGuard({
vmnet	  network: PROXY.network,
vmpath	  logPath: VMGUARD_LOG,
snapshot	const AFK_AMBIENT_SNAPSHOT = { ...process.env };
todelete	for (const name of AFK_PLAN.toDelete) delete process.env[name];
mkdir	  mkdirSync(resolve(import.meta.dirname, "..", @OUTBOX_MKARGS@), { recursive: true });
queue	  queueResult = await runQueue({
sandbox	  sandbox: humanOnlySandbox({ docker, tree: resolve(import.meta.dirname, ".."), imageName: "@IMAGE@", mounts: [...configMounts, { hostPath: "@OUTBOX_REL@", sandboxPath: "@OUTBOX_TARGET@" }], network: PROXY.network }),
maxiter	  maxIterations: 10,
ghtoken	  ghToken: AFK_GH_TOKEN,
env	  env: AFK_PLAN.forwarded,
gates	  gates: { suiteGate: null, shapeGate: null, deepGate: null, deepDefaults: null, baselineGate: null, probeGate: null, probeSandbox: null, gateStaging: null },
vmstop	      vmGuard?.stop();
teardown	      await PROXY.teardown();
exit	process.exit(queueResult.exitCode);
AFK_MAIN_LITERALS_EOF
}

afkslice_resolve_main_literals() {
  local key text
  while IFS=$'\t' read -r key text; do
    text="${text//@EXCL_JS@/$AFK_EXCL_JS}"
    text="${text//@OUTBOX_MKARGS@/$AFK_OUTBOX_MKARGS}"
    text="${text//@IMAGE@/$IMAGE_AFK}"
    text="${text//@OUTBOX_REL@/$AFK_OUTBOX_REL}"
    text="${text//@OUTBOX_TARGET@/$AFK_OUTBOX_TARGET}"
    printf '%s\t%s\n' "$key" "$text"
  done < <(afkslice_main_literals)
}

afkslice_write_wiring_awk() {
  mkdir -p "$AFK_TMP"
  afkslice_resolve_main_literals > "$AFK_TMP/mainlits.tsv"
  afkslice_write_wiring_awk_prologue
  afkslice_write_wiring_awk_queue_open
  afkslice_write_wiring_awk_queue_rules
  afkslice_write_wiring_awk_queue_end
}

afkslice_write_wiring_awk_prologue() {
  cat > "$AFK_TMP/wiring.awk" <<'AFK_WIRING_PROLOGUE_EOF'
BEGIN {
  while ((getline row < lits) > 0) {
    tab = index(row, "\t")
    LIT[substr(row, 1, tab - 1)] = substr(row, tab + 1)
  }
  close(lits)
}
function L(key) {
  if (!(key in LIT)) { print "wiring literal missing: " key > "/dev/stderr"; exit 3 }
  return LIT[key]
}
/^import \{ existsSync \} from "node:fs";$/ && !imports_done {
  print L("imp_fs")
  print L("imp_path")
  print L("imp_guard")
  print L("imp_queue")
  print L("imp_sandbox")
  print L("imp_proxy")
  print L("imp_fwd")
  print L("imp_vm")
  imports_done=1
  next
}
/^delete process\.env\.GH_TOKEN;$/ && !token_done {
  print L("gh_token")
  print
  nx = split(excl_fwd, xf, " ")
  for (xi = 1; xi <= nx; xi++) print "delete process.env." xf[xi] ";"
  token_done=1
  next
}
/^\/\/ Blank template: customize this to build your own orchestration\.$/ && !guard_done {
  print L("guard")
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
  print L("forwards")
  print L("noforwards")
  print "  console.error(\"ERROR: no forwards in the credential-proxy store (\" + join(process.env.RPI_PROXY_STORE_DIR ?? DEFAULT_STORE_DIR, \"forwards.env\") + \") — the store is the one credential source; run bin/bootstrap-store.sh (fresh host) or bin/migrate-proxy-stage1.sh (an old .sandcastle/.env), then re-run bin/afk.sh.\");"
  print "  process.exit(1);"
  print "}"
  print L("plan")
  print "  declared: Object.keys(AFK_FORWARDS),"
  print "  forwards: AFK_FORWARDS,"
  print "  exclude: " excl_js ","
  print "});"
  print L("proxy")
  print L("vmlog")
  print "let vmGuard;"
  print L("snapshot")
  print L("todelete")
  print "let queueResult;"
  print "let failed = false;"
  print "let failure;"
  print "let cleanupFailed = false;"
  print "let cleanupError;"
  print "try {"
  no = split(outbox_rel, ob, "/")
  mkargs = ""
  for (oi = 1; oi <= no; oi++) mkargs = mkargs (oi > 1 ? ", " : "") "\"" ob[oi] "\""
  print L("vmopen")
  print L("vmnet")
  print L("vmpath")
  print "  warn: (line: string) => console.error(`WARNING: ${line}`),"
  print "  });"
  print L("mkdir")
  print L("queue")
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
  print L("sandbox")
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
  print L("maxiter")
  print L("ghtoken")
  print L("env")
  print L("gates")
  print "  });"
  print "} catch (err) {"
  print "  failed = true;"
  print "  failure = err;"
  print "} finally {"
  print "  try {"
  print "    try {"
  print L("vmstop")
  print "    } finally {"
  print L("teardown")
  print "    }"
  print "  } catch (err) {"
  print "    cleanupFailed = true;"
  print "    cleanupError = err;"
  print "  }"
  print "  for (const name of AFK_PLAN.toDelete) {"
  print "    if (AFK_AMBIENT_SNAPSHOT[name] !== undefined) process.env[name] = AFK_AMBIENT_SNAPSHOT[name];"
  print "  }"
  print "  if (failed && cleanupFailed) console.error(`WARNING: proxy lifecycle cleanup failed after the run: ${cleanupError}`);"
  print "}"
  print "if (failed) throw failure;"
  print "if (cleanupFailed) throw cleanupError;"
  print L("exit")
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
