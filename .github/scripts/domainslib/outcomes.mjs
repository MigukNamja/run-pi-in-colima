import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { CANARY_STEP, canaryRefusalLine, denyChildEnv, runCanary } from "../egress-deny.mjs";
import { requiresState } from "../deps-satisfied.mjs";
import { childEnv, suiteDenyPlan } from "./child.mjs";
import { verdictOf } from "./runone.mjs";

export function publishLog(root, logPath) {
  try {
    const dest = join(root, ".sandcastle", "logs", basename(logPath));
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(logPath, dest);
    return dest;
  } catch {
    return logPath;
  }
}

export function canaryRefusalExit(plan, result) {
  if (plan.mode !== "docker") return null;
  const runnerCommand = result.selected[0]?.domain.suite[0]?.command ?? result.contract.command;
  const runner = (runnerCommand ?? "node").trim().split(/\s+/)[0] || "node";
  const said = runCanary(plan, denyChildEnv(plan, childEnv(false, runnerCommand)), runner, { spawnSync });
  if (!said) return null;
  process.stdout.write(`== ${CANARY_STEP}\n   ${canaryRefusalLine(said)}\n`);
  return 3;
}

function requiresOutcome(root, requires) {
  const absent = [];
  const stale = [];
  for (const need of requires || []) {
    const st = requiresState(root, need);
    if (st.state === "absent") absent.push(need);
    else if (st.state === "stale") stale.push({ need, served: st.served, current: st.current });
  }
  return { absent, stale };
}

function staleRequiresWhy(stale) {
  return stale
    .map(
      (s) =>
        `${s.need.path} is served by ${s.need.servedBy} but the baked tree is stale — baked lockfile ${s.served}, current ${s.current} — the served tree is rebuilt by the image, never provisioned into the shared tree; relaunch the launcher (bin/afk.sh) to rebuild the image once`,
    )
    .join("; ");
}

export function runRequiresGate(root, name, requires, opts, notRun) {
  const { absent, stale } = requiresOutcome(root, requires);
  if (stale.length > 0) {
    process.stdout.write(`   FAIL ${name} — ${staleRequiresWhy(stale)}\n`);
    return "fail";
  }
  if (absent.length > 0) {
    const why = absent.map((need) => `${need.path} is missing (${need.hint})`).join("; ");
    notRun.push(name);
    process.stdout.write(`   ${opts.strict ? "FAIL" : "SKIP"} ${name} — ${why}\n`);
    return "skip";
  }
  return null;
}

export function runVerdictOutcome(root, name, entry, logBase, ran) {
  process.stdout.write(`   duration ${name} — ${ran.elapsedSecs}s\n`);
  if (ran.exceeded) {
    process.stdout.write(`   FAIL ${name} — exceeded ${ran.exceeded.timeoutSecs}s — ${entry.command}\n`);
    process.stdout.write(`   log  ${publishLog(root, ran.logPath)}\n`);
    return "fail";
  }
  const verdict = verdictOf(root, ran.logPath, entry);
  if (ran.status === 0 && (verdict === null || verdict === 0)) {
    process.stdout.write(`   PASS ${name} — ${entry.command}\n`);
    return "pass";
  }
  process.stdout.write(`   FAIL ${name} — ${entry.command} exited ${ran.status}${verdict === null ? "" : ` (verdict ${verdict})`}\n`);
  process.stdout.write(`   log  ${publishLog(root, ran.logPath)}\n`);
  return "fail";
}

export function executionExitCode(opts, tally, contractOk, notRun) {
  if (tally.failed.length > 0 || contractOk !== "pass") return 1;
  if (opts.strict && notRun.length > 0) return 1;
  if (tally.passed.length === 0 && contractOk !== "pass") return 3;
  return 0;
}
