import { strict as assert } from "node:assert";
import { readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

const CAPTURE_SUBPATH = join(".sandcastle", "logs", "coverage-capture");
const INFO_SUFFIX_RE = /\.info$/;

export function coverageCaptureDir(root) {
  assert(typeof root === "string" && root !== "", `coverageCaptureDir was handed root ${JSON.stringify(root)}, which is not the path of a judged tree — coverageCapturePaths passes the root the capture was taken in`);
  const dir = join(root, CAPTURE_SUBPATH);
  assert(dir === join(root, CAPTURE_SUBPATH) && dir.endsWith("coverage-capture"), `coverageCaptureDir resolved root ${JSON.stringify(root)} to ${JSON.stringify(dir)}, which is not the capture directory beneath that root — the join of CAPTURE_SUBPATH onto the root is what this function returns`);
  return dir;
}

/**
 * The capture the whole-tree gate produces for one tree, keyed by the judged
 * tree oid so the coverage gate can never score a diff against a capture of a
 * different tree: <tree>.info is the lcov, <tree>.json the record naming the
 * run that produced it.
 */

export function coverageCapturePaths(root, tree) {
  assert(typeof root === "string" && root !== "", `the capture paths were asked under root ${JSON.stringify(root)}; it names the judged tree`);
  assert(typeof tree === "string" && tree !== "", `the capture paths were asked for tree ${JSON.stringify(tree)}; the capture is keyed by the judged tree oid`);
  const dir = coverageCaptureDir(root);
  const paths = {
    dir,
    lcov: join(dir, `${tree}.info`),
    record: join(dir, `${tree}.json`),
  };
  assert(paths.dir === dir && paths.lcov === join(dir, `${tree}.info`) && paths.record === join(dir, `${tree}.json`), `the capture paths named ${JSON.stringify(paths)}; the lcov and the record sit beside the capture dir keyed by the tree`);
  return paths;
}

export function coverageCaptureFailRefusal({ gate, phase, tail, why = null, kind = "suite" }) {
  assert(typeof phase === "string" && phase !== "", `the capture refusal was built for phase ${JSON.stringify(phase)}; it names the gate step whose capture failed`);
  assert(typeof tail === "string", `the capture refusal carries tail ${JSON.stringify(tail)}; the captured output rides the refusal as text`);
  assert(kind === "suite" || kind === "capture", `the capture refusal was built as kind ${JSON.stringify(kind)}; the refusal is a suite failure or a converter refusal`);
  const refusal = {
    kind,
    repair:
      `the whole-tree gate's coverage capture (${phase}) did not produce a usable basis for the #654 changed-line gate — ` +
      (kind === "capture" ? `the converter refused the record itself (exit 4): the capture is defective rather than merely failed, because a module that ran cannot be uncovered. ` : "") +
      `a did-not-run outcome is a failure at a gate, never a skip: no capture, no landing, so the whole-tree pass is not recorded and the next boundary re-runs both. ` +
      `The captured output is below. Raise AFK_TEST_TIMEOUT_SECS only if the run is legitimately slow, never to wave the gate.`,
    mergeErr: tail,
    detail: `${why ?? "coverage capture failed"}${gate ? ` (bound ${gate.timeoutSecs}s per step)` : ""}`.trim(),
  };
  assert(refusal.mergeErr === tail && refusal.kind === kind, `the built refusal echoes ${JSON.stringify(refusal.mergeErr)} / ${JSON.stringify(refusal.kind)} instead of the ${JSON.stringify(tail)} / ${JSON.stringify(kind)} it was handed`);
  return refusal;
}

export const COVERAGE_CAPTURE_KEEP = 4;

export function pruneCoverageCapturesBestEffort(dir, keepTree) {
  assert(typeof dir === "string" && dir !== "", `the capture prune was asked over dir ${JSON.stringify(dir)}; it is the tree's coverage-capture directory`);
  assert(typeof keepTree === "string" && keepTree !== "", `the capture prune was told to keep tree ${JSON.stringify(keepTree)}; the judged tree's capture always survives`);
  const pruned = prune(dir, keepTree);
  assert(pruned === undefined, `the best-effort prune of ${JSON.stringify(dir)} answered ${JSON.stringify(pruned)}; it prunes, swallows or says nothing`);
  return pruned;
}

function prune(dir, keepTree) {
  assert(typeof dir === "string" && dir !== "", `the prune body walks dir ${JSON.stringify(dir)}; it is the coverage-capture directory`);
  assert(typeof keepTree === "string" && keepTree !== "", `the prune body spares ${JSON.stringify(keepTree)}; the judged tree's capture is never pruned`);
  try {
    const infos = readdirSync(dir).filter((f) => f.endsWith(".info"));
    if (infos.length <= COVERAGE_CAPTURE_KEEP + 1) return undefined;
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
      rmSync(join(dir, `${f.replace(INFO_SUFFIX_RE, "")}.json`), { force: true });
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/**
 * The capture half of the whole-tree gate (#654): re-runs the suite in the
 * same throwaway worktree under a workdir-relative NODE_V8_COVERAGE — via suite-guard,
 * which drives the nine suite globs' node --test children — then converts the V8
 * dumps to lcov with harness/lib/v8tolcov.mjs (whose twin remap already
 * attributes .sandcastle/ twins to their source twins), and records both
 * keyed by the judged tree for the coverage gate to score against. Runs only
 * after the suite itself has passed; any capture failure refuses (kind
 * "suite") without recording the pass, so a repair attempt cannot strand the
 * landing on a tree whose capture never comes.
 */
