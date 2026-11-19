import { spawn, spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { mountedTreeRefusal } from "../afkgatemount.mjs";
import { gateStepRefusal } from "./afksync-mergedtree.mjs";

export function egressDenyRefusal(plan) {
  const probe = plan.probe ?? {};
  const parts = [probe.unshare ? `unshare: ${probe.unshare}` : null, probe.docker ? `docker: ${probe.docker}` : null, probe.image ? `image: ${probe.image}` : null].filter(Boolean);
  return {
    kind: "capability",
    repair:
      `the whole-tree gate cannot run under the subprocess egress deny (#568) — no deny mechanism is available here (${parts.join("; ")}). The landing refuses to test the tree with the internet open, so nothing lands: install a mechanism — unshare (util-linux + iproute2 on Linux) or a working docker with the repo's images built (bin/afk.sh builds sandcastle:run-pi-in-colima-afk) — and re-run. That is the host's capability, not the tree: no session, no repair commit.`,
    mergeErr: null,
    detail: `egress deny unavailable for the suite gate: ${parts.join("; ")}`,
  };
}

export function probeSpawnFacts({ wt, execPath }) {
  let real = null;
  try {
    real = realpathSync(execPath);
  } catch {
    real = null;
  }
  const interpreter = real && real !== execPath ? `${execPath} → ${real}` : execPath;
  return `cwd ${wt}: ${existsSync(wt) ? "present" : "gone"}; interpreter ${interpreter}: ${existsSync(execPath) ? "present" : "missing"}; node ${process.version}`;
}

export function readEgressDenyPlan(wt, execPath = process.execPath) {
  const facts = probeSpawnFacts({ wt, execPath });
  if (!existsSync(wt)) return { error: "the throwaway worktree was gone before the probe ran", spawn: true, facts };
  if (!existsSync(join(wt, ".github", "scripts", "egress-deny.mjs"))) return { absent: true };
  const r = spawnSync(execPath, [".github/scripts/egress-deny.mjs", "plan", "--json"], { cwd: wt, encoding: "utf8", timeout: 30000, env: { ...process.env, PWD: wt } });
  if (r.error) return { error: `${r.error.code ?? String(r.error)} — the probe's spawn never ran a process`, spawn: true, facts };
  const line = String(r.stdout ?? "").split("\n").find((l) => l.trim().startsWith("{"));
  try {
    const plan = JSON.parse(line ?? "");
    if (plan && typeof plan.mode === "string") return { plan, execPath };
    return { error: `unparseable plan output` };
  } catch {
    return { error: `unparseable plan output` };
  }
}

export function egressWrappedArgv(deny, argv) {
  if (deny.plan.mode === "unshare" || deny.plan.mode === "docker") {
    return [deny.execPath ?? process.execPath, ".github/scripts/egress-deny.mjs", "exec", "--plan", JSON.stringify(deny.plan), "--", ...argv];
  }
  return argv;
}

export function egressPlanArgv({ deny, gate }) {
  return egressWrappedArgv(deny, gate.testArgv);
}

export function egressProbeRepair(deny) {
  if (deny.spawn) {
    return (
      `the whole-tree gate's egress deny plan probe never ran a process (${deny.error}) — the landing refuses to test the tree with the deny's real state unknown, so nothing lands (fail closed). ` +
      `The facts at the failure point: ${deny.facts}. This is the boundary's own environment, not the deny's mechanism — do not install or reconfigure unshare/docker for it — and no session can repair it from inside the tree: re-run the sync once the host's interpreter and workspace are stable.`
    );
  }
  return `the subprocess egress deny could not be established for the whole-tree gate (#568) — the plan probe itself failed (${deny.error}) — the landing refuses to test the tree with unknown network state, so nothing lands (fail closed). Fix the deny (unshare on Linux, docker with the repo's images on macOS) and re-run.`;
}

export function egressProbeRefusal({ deny, logPath, wt }) {
  if (deny.error) {
    return gateStepRefusal({
      repair: egressProbeRepair(deny),
      logPath,
      detail: `egress deny plan probe failed: ${deny.error}${deny.facts ? ` — ${deny.facts}` : ""}`,
    });
  }
  if (deny.plan.mode === "none") return egressDenyRefusal(deny.plan);
  return mountedTreeRefusal({ wt, deny });
}

export function suiteEnv({ verifyLog, verifyBase = null }) {
  const env = { ...process.env, CI: "true" };
  if (verifyBase) env.VERIFY_BASE = verifyBase;
  if (verifyLog) env.VERIFY_LOG = verifyLog;
  return env;
}
