import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runGateCommand, suiteEnv } from "./afksync-bounded.mjs";
import { coverageCapturePaths, coverageCaptureFailRefusal, pruneCoverageCapturesBestEffort } from "./afksync-capturefiles.mjs";
import { hasArgv } from "./afksync-freshness.mjs";

export async function runCaptureStep({ cwd, argv, gate, logPath, env = undefined }) {
  assert(typeof cwd === "string" && cwd.length > 0, `runCaptureStep ran the capture in ${JSON.stringify(cwd)}, which is the throwaway worktree the gate built — an empty cwd would run the suite in the launcher's own directory and capture coverage of a tree the gate is not judging`);
  assert(Number.isInteger(gate.timeoutSecs) && gate.timeoutSecs > 0, `runCaptureStep handed the gate's bound of ${JSON.stringify(gate.timeoutSecs)} to the bounded runner, which multiplies it by a thousand to kill the capture — a bound that is not a positive number of seconds either never fires or kills the run at once`);
  return runGateCommand({ cwd, argv, timeoutSecs: gate.timeoutSecs, logPath, env });
}

export async function recordCapture({ root, keys, produced, wt }) {
  assert(typeof produced === "string" && produced.length > 0, `recordCapture copied ${JSON.stringify(produced)} to the capture path the coverage gate scores against, and an empty source path would record a capture of nothing while the gate reads it as this landing's basis`);
  assert(typeof keys.tree === "string" && keys.tree.length > 0, `recordCapture keyed the capture by the judged tree ${JSON.stringify(keys.tree)}, and the coverage gate refuses a record whose tree is not the one it is scoring — an empty key would make every capture look like every other tree's`);
  const { dir, lcov, record } = coverageCapturePaths(root, keys.tree);
  mkdirSync(dir, { recursive: true });
  copyFileSync(produced, lcov);
  writeFileSync(
    record,
    JSON.stringify(
      {
        tree: keys.tree,
        tip: keys.tip,
        head: keys.head,
        testedAt: new Date().toISOString(),
        producedBy: "the whole-tree gate's V8 capture: node .github/scripts/suite-guard.mjs over the nine suite globs under NODE_V8_COVERAGE, converted by node harness/lib/v8tolcov.mjs",
        capturedIn: wt,
      },
      null,
      2,
    ) + "\n",
  );
  pruneCoverageCapturesBestEffort(dir, keys.tree);
}

export function captureStepRefusal({ gate, cap }) {
  assert(cap.r.status !== 0, `captureStepRefusal wrote a refusal for a capture run that exited ${JSON.stringify(cap.r.status)}, and the phase text it builds says the suite run under NODE_V8_COVERAGE failed or timed out — a run that passed has no refusal to write`);
  assert(typeof cap.tail === "string", `captureStepRefusal carried the captured output ${JSON.stringify(cap.tail)} onto the refusal, and the refusal hands that text to the human as the diagnosis of the failed capture`);
  const timedOut = cap.r.timedOut;
  const phase = `the suite run under NODE_V8_COVERAGE (${timedOut ? `timed out at ${gate.timeoutSecs}s` : "failed"})`;
  return coverageCaptureFailRefusal({ gate, phase, tail: cap.tail, why: `the V8-captured suite run ${timedOut ? "timed out" : "failed"}` });
}

export async function runConvertStep({ wt, gate, logPath }) {
  assert(typeof wt === "string" && wt.length > 0, `runConvertStep converted the capture inside ${JSON.stringify(wt)}, the throwaway worktree that holds coverage/v8, and an empty cwd would look for the V8 dumps in the launcher's own directory`);
  assert(Array.isArray(gate.convertArgv) && gate.convertArgv.length > 0, `runConvertStep ran the converter's argv ${JSON.stringify(gate.convertArgv)}, and runCapturePhases only reaches it when the gate declares one — an empty argv would spawn nothing and report a conversion that never ran`);
  const conv = await runCaptureStep({ cwd: wt, argv: gate.convertArgv, gate, logPath });
  if (conv.r.status === 0) return null;
  const refused = conv.r.status === 4;
  const why = `the lcov conversion ${refused ? "refused the record as defective" : "failed"}`;
  return coverageCaptureFailRefusal({ gate, phase: "the lcov conversion (node harness/lib/v8tolcov.mjs)", tail: conv.tail, why, kind: refused ? "capture" : "suite" });
}

export async function runCapturePhases({ wt, gate, logPath, env }) {
  assert(Array.isArray(gate.captureArgv) && gate.captureArgv.length > 0, `runCapturePhases ran the capture's argv ${JSON.stringify(gate.captureArgv)}, and the whole-tree gate only reaches it when the gate declares one — an empty argv would spawn nothing and record a capture that was never taken`);
  const cap = await runCaptureStep({ cwd: wt, argv: gate.captureArgv, gate, logPath, env });
  assert(Number.isInteger(cap.r.status), `runCapturePhases branched on the capture run's exit status ${JSON.stringify(cap.r.status)}, and a status that is not a number is neither the pass it records nor a refusal it raises, so the phases would quietly report neither`);
  if (cap.r.status !== 0) return { refusal: captureStepRefusal({ gate, cap }), cap };
  return { refusal: hasArgv(gate.convertArgv) ? await runConvertStep({ wt, gate, logPath }) : null, cap };
}

export async function runCoverageCapture({ root, wt, gate, logPath, keys }) {
  assert(typeof root === "string" && root.length > 0, `runCoverageCapture recorded the capture under ${JSON.stringify(root)}, the judged tree, and the coverage gate later reads it back from that same root — a root that is not the tree would record the capture where the gate never looks`);
  assert(typeof keys === "object" && keys !== null, `runCoverageCapture keyed the recorded capture on ${JSON.stringify(keys)}, and it reads .tree, .tip and .head off them into the record — a value that is not an object records undefined as the basis of the landing`);
  const suiteEnvCapture = suiteEnv({ verifyLog: null });
  suiteEnvCapture.NODE_V8_COVERAGE = "coverage/v8";
  const { refusal, cap } = await runCapturePhases({ wt, gate, logPath, env: suiteEnvCapture });
  if (refusal) return refusal;
  const produced = join(wt, "coverage", "js-lcov.info");
  if (!existsSync(produced)) {
    return coverageCaptureFailRefusal({ gate, phase: "the lcov conversion (node harness/lib/v8tolcov.mjs)", tail: cap.tail, why: "the capture step exited 0 but wrote no coverage/js-lcov.info" });
  }
  try {
    await recordCapture({ root, keys, produced, wt });
  } catch (e) {
    return coverageCaptureFailRefusal({ gate, phase: "recording the capture", tail: cap.tail, why: e?.message ?? String(e) });
  }
  return null;
}
