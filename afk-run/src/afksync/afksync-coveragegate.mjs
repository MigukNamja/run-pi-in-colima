import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { revOf } from "./afksync-base.mjs";
import { runGateCommand } from "./afksync-bounded.mjs";
import { coverageCapturePaths } from "./afksync-capturefiles.mjs";
import { coverageMisconfigRefusal, coverageBasisRefusal, coverageVerdictRefusal, coverageRunnerRefusal } from "./afksync-coveragerefusal.mjs";

export function coveragePassLines(verdict) {
  const { lines = 0, files = 0 } = verdict.judged ?? {};
  return `==> The AFK run's sync: coverage pass, ${lines} lines in ${files} files\n    ${verdict.detail}\n`;
}

export function tryReadJsonFile(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

export function coverageCliPath() {
  return join(import.meta.dirname, "..", "diffcov.mjs");
}

/**
 * The changed-line coverage gate (#654): scores the landing's own
 * diff — every added candidate line must carry a DA count >= 1 in the capture
 * the whole-tree gate produced for exactly this tree — via afk-run/src/
 * diffcov.mjs, measured-only (a missing or stale capture refuses, never
 * passes) and fail-closed (a scorer that cannot run refuses too).
 */
/**
 * The judged tree's capture-record state (#663): fresh only when the record
 * names exactly this tree and its lcov sits beside it — the same test the
 * coverage gate applies before scoring, so the reuse path can check the basis
 * with one predicate and never hand the gate a capture it would refuse.
 */

export function captureRecordState({ root, tree }) {
  const { lcov, record } = coverageCapturePaths(root, tree);
  const rec = tryReadJsonFile(record);
  if (!rec || rec.tree !== tree) {
    return { fresh: false, why: existsSync(record) ? "the capture record names a different tree (a stale capture)" : "no capture record exists for the judged tree" };
  }
  if (!existsSync(lcov)) return { fresh: false, why: "the capture record exists but its lcov is missing" };
  return { fresh: true, why: null };
}

export function coverageBasisRefusalFor({ root, tree, gateKeys }) {
  const base = (gateKeys?.head || revOf(root, "HEAD") || "").trim();
  if (!base) {
    return coverageBasisRefusal({ why: "the base to diff the landing against does not resolve", tree, lcovPath: "n/a" });
  }
  const { lcov } = coverageCapturePaths(root, tree);
  const state = captureRecordState({ root, tree });
  if (!state.fresh) {
    return coverageBasisRefusal({ why: state.why, tree, lcovPath: lcov });
  }
  return { base, lcov };
}

function strandArgs(gateKeys, commit) {
  const strand = gateKeys?.tip || commit;
  return strand ? ["--strand", strand] : [];
}

export async function runCoverageGate({ root, tree, gateKeys = null, commit = null, gate, out }) {
  const misconfig = coverageMisconfigRefusal(gate);
  if (misconfig) return misconfig;
  const basis = coverageBasisRefusalFor({ root, tree, gateKeys });
  if (basis.kind) return basis;
  const { base, lcov } = basis;
  mkdirSync(join(root, "tmp"), { recursive: true });
  const stamp = `afk-coverage-${process.pid}-${Date.now().toString(36)}`;
  const logPath = join(root, "tmp", `${stamp}.log`);
  const verdictPath = join(root, "tmp", `${stamp}.json`);
  try {
    const step = await runGateCommand({
      cwd: root,
      argv: ["node", coverageCliPath(), "--root", root, "--base", base, "--head", tree, "--lcov", lcov, ...strandArgs(gateKeys, commit), "--json", verdictPath],
      timeoutSecs: gate.timeoutSecs,
      logPath,
    });
    const verdict = existsSync(verdictPath) ? tryReadJsonFile(verdictPath) : null;
    if (verdict?.verdict === "refuse") return coverageVerdictRefusal({ verdict, tail: step.tail });
    if (step.r.status === 0 && verdict?.verdict === "pass") {
      out.write(coveragePassLines(verdict));
      return null;
    }
    return coverageRunnerRefusal({ step, gate });
  } finally {
    rmSync(logPath, { force: true });
    rmSync(verdictPath, { force: true });
  }
}
