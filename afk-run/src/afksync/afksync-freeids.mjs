import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { runGateCommand } from "./afksync-bounded.mjs";

export function freeIdsPassLines(verdict) {
  return `==> The AFK run's sync: free identifiers pass, ${verdict.checked} modules\n    ${verdict.detail}\n`;
}

export function defaultFreeIdsGate(env = process.env) {
  const n = Number.parseInt(env?.AFK_FREEIDS_TIMEOUT_SECS ?? "", 10);
  return { timeoutSecs: Number.isFinite(n) && n > 0 ? n : 30 };
}

export function freeIdsCliPath() {
  return join(import.meta.dirname, "..", "freeids.mjs");
}

function freeIdsRefusal(repair, detail, mergeErr = null) {
  return { kind: "freeids", repair, mergeErr, detail };
}

export function freeIdsMisconfigRefusal(gate) {
  if (Number.isFinite(gate?.timeoutSecs) && gate.timeoutSecs > 0) return null;
  return freeIdsRefusal("the free-identifier gate is misconfigured (no time bound) — the check cannot be bounded, so nothing lands (fail closed).", "free-identifier gate misconfigured");
}

export function freeIdsVerdictRefusal({ verdict, tail }) {
  return freeIdsRefusal(verdict.repair, `freeids verdict: refuse — ${verdict.detail}`, tail);
}

export function freeIdsRunnerRefusal({ step, gate }) {
  const bound = step.r.timedOut ? `, killed at the ${gate.timeoutSecs}s bound` : "";
  return freeIdsRefusal(
    `the free-identifier check did not produce a usable verdict (exit ${step.r.status}${bound}) — a did-not-run outcome is a failure at a gate, never a skip: nothing lands. The captured output is below.`,
    "the freeids checker produced no verdict",
    step.tail,
  );
}

function readVerdict(path) {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

export async function runFreeIdsGate({ root, tree, gate, out }) {
  const misconfig = freeIdsMisconfigRefusal(gate);
  if (misconfig) return misconfig;
  mkdirSync(join(root, "tmp"), { recursive: true });
  const stamp = `afk-freeids-${process.pid}-${Date.now().toString(36)}`;
  const logPath = join(root, "tmp", `${stamp}.log`);
  const verdictPath = join(root, "tmp", `${stamp}.json`);
  try {
    const step = await runGateCommand({
      cwd: root,
      argv: ["node", "--expose-internals", freeIdsCliPath(), "--root", root, "--head", tree, "--json", verdictPath],
      timeoutSecs: gate.timeoutSecs,
      logPath,
    });
    const verdict = readVerdict(verdictPath);
    if (verdict?.verdict === "refuse") return freeIdsVerdictRefusal({ verdict, tail: step.tail });
    if (step.r.status === 0 && verdict?.verdict === "pass") {
      out.write(freeIdsPassLines(verdict));
      return null;
    }
    return freeIdsRunnerRefusal({ step, gate });
  } finally {
    rmSync(logPath, { force: true });
    rmSync(verdictPath, { force: true });
  }
}
