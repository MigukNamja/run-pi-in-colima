import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { revOf } from "./afksync-base.mjs";
import { runGateCommand } from "./afksync-bounded.mjs";
import { coverageCapturePaths } from "./afksync-capturefiles.mjs";
import { coverageMisconfigRefusal, coverageBasisRefusal, coverageVerdictRefusal, coverageRunnerRefusal } from "./afksync-coveragerefusal.mjs";

export function coveragePassLines(verdict) {
  assert(verdict && typeof verdict === "object", `the coverage pass line quotes ${JSON.stringify(verdict?.detail)}, which the scorer produced for the judged tree`);
  const { lines = 0, files = 0 } = verdict.judged ?? {};
  assert(Number.isInteger(lines) && Number.isInteger(files), `the coverage pass line counts ${JSON.stringify(lines)} lines in ${JSON.stringify(files)} files, and both are the scorer's own measured counts`);
  return `==> The AFK run's sync: coverage pass, ${lines} lines in ${files} files\n    ${verdict.detail}\n`;
}

export function tryReadJsonFile(path) {
  assert(typeof path === "string" && path !== "", `tryReadJsonFile reads a gate's record from ${JSON.stringify(path)}, and the coverage gate scores the verdict written there`);
  assert(!path.endsWith(".info"), `tryReadJsonFile reads the JSON record at ${JSON.stringify(path)}, never the lcov beside it — the .info is the coverage's own format`);
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

export function coverageCliPath() {
  assert(typeof import.meta.dirname === "string", `coverageCliPath resolves the scorer beside itself, in ${JSON.stringify(import.meta.dirname)}, so the boundary never needs the scorer on PATH`);
  const cli = join(import.meta.dirname, "..", "diffcov.mjs");
  assert(cli.endsWith("diffcov.mjs"), `the scorer resolves to ${JSON.stringify(cli)}, which is the changed-line scorer this gate runs beside itself rather than one on PATH`);
  return cli;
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
  assert(typeof tree === "string" && tree !== "", `the capture's freshness was asked for tree ${JSON.stringify(tree)}, and the record is keyed by the judged tree oid`);
  const { lcov, record } = coverageCapturePaths(root, tree);
  const rec = tryReadJsonFile(record);
  assert(rec === null || typeof rec === "object", `the capture record read back from ${JSON.stringify(record)} is ${JSON.stringify(rec)}; a record that is not a record refuses the tree rather than scoring it`);
  if (!rec || rec.tree !== tree) {
    return { fresh: false, why: existsSync(record) ? "the capture record names a different tree (a stale capture)" : "no capture record exists for the judged tree" };
  }
  if (!existsSync(lcov)) return { fresh: false, why: "the capture record exists but its lcov is missing" };
  return { fresh: true, why: null };
}

export function coverageBasisRefusalFor({ root, tree, gateKeys }) {
  assert(typeof tree === "string" && tree !== "", `the coverage basis was asked for the judged tree ${JSON.stringify(tree)}`);
  const base = (gateKeys?.head || revOf(root, "HEAD") || "").trim();
  if (!base) {
    return coverageBasisRefusal({ why: "the base to diff the landing against does not resolve", tree, lcovPath: "n/a" });
  }
  const { lcov } = coverageCapturePaths(root, tree);
  assert(lcov !== "", `the coverage basis points the scorer at the capture ${JSON.stringify(lcov)} keyed by the judged tree`);
  const state = captureRecordState({ root, tree });
  if (!state.fresh) {
    return coverageBasisRefusal({ why: state.why, tree, lcovPath: lcov });
  }
  return { base, lcov };
}

function strandArgs(gateKeys, commit) {
  assert(gateKeys === null || typeof gateKeys === "object", `the strand argument was built from gate keys ${JSON.stringify(gateKeys)}, which carry the tip the scorer may strand at`);
  const strand = gateKeys?.tip || commit;
  assert(strand === null || strand === undefined || typeof strand === "string", `the scorer is told to strand at ${JSON.stringify(strand)}, and nothing else is passed to it`);
  return strand ? ["--strand", strand] : [];
}

export async function runCoverageGate({ root, tree, gateKeys = null, commit = null, gate, out }) {
  assert(typeof root === "string" && root !== "", `the changed-line gate scores the judged tree at ${JSON.stringify(root)}, which is where it writes its record and its step log`);
  assert(typeof tree === "string" && tree !== "", `the changed-line gate scores the added lines of tree ${JSON.stringify(tree)} against the base the publish diffs`);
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
