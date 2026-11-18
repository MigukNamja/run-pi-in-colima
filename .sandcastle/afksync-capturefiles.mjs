import { readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

export function coverageCaptureDir(root) {
  return join(root, ".sandcastle", "logs", "coverage-capture");
}

/**
 * The capture the whole-tree gate produces for one tree, keyed by the judged
 * tree oid so the coverage gate can never score a diff against a capture of a
 * different tree: <tree>.info is the lcov, <tree>.json the record naming the
 * run that produced it.
 */

export function coverageCapturePaths(root, tree) {
  return {
    dir: coverageCaptureDir(root),
    lcov: join(coverageCaptureDir(root), `${tree}.info`),
    record: join(coverageCaptureDir(root), `${tree}.json`),
  };
}

export function coverageCaptureFailRefusal({ gate, phase, tail, why = null, kind = "suite" }) {
  return {
    kind,
    repair:
      `the whole-tree gate's coverage capture (${phase}) did not produce a usable basis for the #654 changed-line gate — ` +
      (kind === "capture" ? `the converter refused the record itself (exit 4): the capture is defective rather than merely failed, because a module that ran cannot be uncovered. ` : "") +
      `a did-not-run outcome is a failure at a gate, never a skip: no capture, no landing, so the whole-tree pass is not recorded and the next boundary re-runs both. ` +
      `The captured output is below. Raise AFK_TEST_TIMEOUT_SECS only if the run is legitimately slow, never to wave the gate.`,
    mergeErr: tail,
    detail: `${why ?? "coverage capture failed"}${gate ? ` (bound ${gate.timeoutSecs}s per step)` : ""}`.trim(),
  };
}

export const COVERAGE_CAPTURE_KEEP = 4;

export function pruneCoverageCapturesBestEffort(dir, keepTree) {
  try {
    const infos = readdirSync(dir).filter((f) => f.endsWith(".info"));
    if (infos.length <= COVERAGE_CAPTURE_KEEP + 1) return;
    const keep = new Set([`${keepTree}.info`]);
    for (const { f } of infos
      .map((f) => ({ f, m: statSync(join(dir, f)).mtimeMs }))
      .sort((a, b) => b.m - a.m)
      .slice(0, COVERAGE_CAPTURE_KEEP)) {
      keep.add(f);
    }
    for (const f of infos) {
      if (keep.has(f)) continue;
      rmSync(join(dir, f), { force: true });
      rmSync(join(dir, `${f.slice(0, -".info".length)}.json`), { force: true });
    }
  } catch {
    return;
  }
}

/**
 * The capture half of the whole-tree gate (#654): re-runs the suite in the
 * same throwaway worktree under a workdir-relative NODE_V8_COVERAGE (the
 * value crosses the egress rung's env allowlist unchanged) — via suite-guard,
 * which drives the nine suite globs' node --test children — then converts the V8
 * dumps to lcov with harness/lib/v8tolcov.mjs (whose twin remap already
 * attributes .sandcastle/ twins to their source twins), and records both
 * keyed by the judged tree for the coverage gate to score against. Runs only
 * after the suite itself has passed; any capture failure refuses (kind
 * "suite") without recording the pass, so a repair attempt cannot strand the
 * landing on a tree whose capture never comes.
 */
