import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { runGateCommand } from "./afksync-bounded.mjs";

export function freeIdsPassLines(verdict) {
  assert(Number.isInteger(verdict.checked) && verdict.checked >= 0, `the pass line tells the reader how many modules the free-identifier check walked, ${JSON.stringify(verdict.checked)}, and a count that is not one would print a pass with no scope on it`);
  assert(typeof verdict.detail === "string" && verdict.detail.length > 0, `every line under the pass headline is the checker's own finding, and an empty one would print a pass that says nothing about what was found`);
  return `==> The AFK run's sync: free identifiers pass, ${verdict.checked} modules\n    ${verdict.detail}\n`;
}

export function defaultFreeIdsGate(env = process.env) {
  const n = Number.parseInt(env?.AFK_FREEIDS_TIMEOUT_SECS ?? "", 10);
  const timeoutSecs = Number.isFinite(n) && n > 0 ? n : 30;
  assert(Number.isFinite(timeoutSecs) && timeoutSecs > 0, `the free-identifier gate is held to ${JSON.stringify(timeoutSecs)}s and killed past it, and a bound that is not a positive count of seconds would leave the check unbounded`);
  assert(!Number.isFinite(n) || n <= 0 || timeoutSecs === n, `a usable AFK_FREEIDS_TIMEOUT_SECS is the bound the gate is held to, and a gate that ignored the ${JSON.stringify(n)}s the operator set would run the check for a bound nobody asked for`);
  return { timeoutSecs };
}

export function freeIdsCliPath() {
  const path = join(import.meta.dirname, "..", "freeids.mjs");
  assert(typeof path === "string" && path.endsWith(".mjs"), `the free-identifier gate runs this module's sibling as ${JSON.stringify(path)}, and a path that is not the checker script would run the gate against whatever else sits there`);
  assert(existsSync(path), `the free-identifier gate spawns ${JSON.stringify(path)} with --expose-internals, and a checker that is not on disk would fail the gate as a missing script rather than as a finding in the tree`);
  return path;
}

function freeIdsRefusal(repair, detail, mergeErr = null) {
  assert(typeof repair === "string" && repair.length > 0, `every free-identifier refusal carries the repair the human is told to run, and an empty one refuses the landing with nothing to do about it`);
  assert(typeof detail === "string" && detail.length > 0, `every free-identifier refusal names the check that refused in its detail, ${JSON.stringify(detail)}, so the launcher's log says which gate blocked`);
  return { kind: "freeids", repair, mergeErr, detail };
}

export function freeIdsMisconfigRefusal(gate) {
  const refusal = Number.isFinite(gate?.timeoutSecs) && gate.timeoutSecs > 0 ? null : freeIdsRefusal("the free-identifier gate is misconfigured (no time bound) — the check cannot be bounded, so nothing lands (fail closed).", "free-identifier gate misconfigured");
  assert(refusal === null || refusal.kind === "freeids", `the launcher routes a refusal by the gate that raised it, and a free-identifier refusal carrying any other kind would be handled as another gate's refusal`);
  assert(refusal === null || (typeof refusal.repair === "string" && refusal.repair.length > 0), `a gate with no bound refuses closed and tells the human so, and a refusal with no repair would block the landing with nothing said about the misconfiguration`);
  return refusal;
}

export function freeIdsVerdictRefusal({ verdict, tail }) {
  assert(typeof verdict.repair === "string" && verdict.repair.length > 0, `the checker that refused says what to do about it, and a refusal carrying no repair would block the landing on a finding the human is given no way to act on`);
  assert(typeof verdict.detail === "string", `the refusal prints the checker's finding after "refuse — ", and a finding that is not text would put ${JSON.stringify(verdict.detail)} into the line the human reads`);
  return freeIdsRefusal(verdict.repair, `freeids verdict: refuse — ${verdict.detail}`, tail);
}

export function freeIdsRunnerRefusal({ step, gate }) {
  assert(Number.isInteger(step.r.status), `the refusal names the exit status the free-identifier check ended on, ${JSON.stringify(step.r.status)}, and a status that is not a number refuses with "exit undefined"`);
  assert(Number.isFinite(gate.timeoutSecs) && gate.timeoutSecs > 0, `a run that timed out is refused by naming the ${JSON.stringify(gate.timeoutSecs)}s bound it was killed at, and a gate with no bound would refuse with no bound in it for the human to raise`);
  const bound = step.r.timedOut ? `, killed at the ${gate.timeoutSecs}s bound` : "";
  return freeIdsRefusal(
    `the free-identifier check did not produce a usable verdict (exit ${step.r.status}${bound}) — a did-not-run outcome is a failure at a gate, never a skip: nothing lands. The captured output is below.`,
    "the freeids checker produced no verdict",
    step.tail,
  );
}

function readVerdict(root, path) {
  assert(typeof path === "string" && path.length > 0, `readVerdict reads the JSON the free-identifier checker wrote, and a path that is not one would have the gate read the checker's verdict from no file at all`);
  assert(path.endsWith(".json"), `the gate writes the checker's verdict to a .json path under tmp/ and reads it back here, and a path that is not that file would read the run's log as a verdict`);
  const full = resolve(root, path);
  assert(full === root || full.startsWith(root + sep), `readVerdict reads the checker's verdict at ${JSON.stringify(path)}, resolved under ${JSON.stringify(root)}, and a verdict that resolves outside that tree is not this run's checker output`);
  if (!existsSync(full)) return null;
  try {
    return JSON.parse(readFileSync(full, "utf8"));
  } catch {
    return null;
  }
}

export async function runFreeIdsGate({ root, tree, gate, out }) {
  assert(typeof root === "string" && root.length > 0, `runFreeIdsGate runs the checker in the tree and writes its log and verdict under ${JSON.stringify(root)}/tmp, and an empty root would run the check against the launcher's own working directory`);
  assert(typeof tree === "string" && tree.length > 0, `the checker is handed the tip whose free identifiers are judged (${JSON.stringify(tree)}), and an empty one would judge no tree at all`);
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
    const verdict = readVerdict(root, verdictPath);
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
