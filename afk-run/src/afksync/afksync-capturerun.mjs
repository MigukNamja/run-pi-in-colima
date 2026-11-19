import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runGateCommand } from "./afksync-bounded.mjs";
import { coverageCapturePaths, coverageCaptureFailRefusal, pruneCoverageCapturesBestEffort } from "./afksync-capturefiles.mjs";
import { egressWrappedArgv, suiteEnv } from "./afksync-egress.mjs";
import { hasArgv } from "./afksync-freshness.mjs";

export async function runCaptureStep({ cwd, argv, gate, logPath, env = undefined }) {
  return runGateCommand({ cwd, argv, timeoutSecs: gate.timeoutSecs, logPath, env });
}

export async function recordCapture({ root, keys, produced, wt }) {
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
  const timedOut = cap.r.timedOut;
  const phase = `the suite run under NODE_V8_COVERAGE (${timedOut ? `timed out at ${gate.timeoutSecs}s` : "failed"})`;
  return coverageCaptureFailRefusal({ gate, phase, tail: cap.tail, why: `the V8-captured suite run ${timedOut ? "timed out" : "failed"}` });
}

export async function runConvertStep({ wt, gate, logPath }) {
  const conv = await runCaptureStep({ cwd: wt, argv: gate.convertArgv, gate, logPath });
  if (conv.r.status === 0) return null;
  const refused = conv.r.status === 4;
  const why = `the lcov conversion ${refused ? "refused the record as defective" : "failed"}`;
  return coverageCaptureFailRefusal({ gate, phase: "the lcov conversion (node harness/lib/v8tolcov.mjs)", tail: conv.tail, why, kind: refused ? "capture" : "suite" });
}

export async function runCapturePhases({ wt, gate, logPath, deny, env }) {
  const argv = deny.absent ? gate.captureArgv : egressWrappedArgv(deny, gate.captureArgv);
  const cap = await runCaptureStep({ cwd: wt, argv, gate, logPath, env });
  if (cap.r.status !== 0) return { refusal: captureStepRefusal({ gate, cap }), cap };
  return { refusal: hasArgv(gate.convertArgv) ? await runConvertStep({ wt, gate, logPath }) : null, cap };
}

export async function runCoverageCapture({ root, wt, gate, logPath, keys, deny }) {
  const suiteEnvCapture = suiteEnv({ verifyLog: null });
  suiteEnvCapture.NODE_V8_COVERAGE = "coverage/v8";
  const { refusal, cap } = await runCapturePhases({ wt, gate, logPath, deny, env: suiteEnvCapture });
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
