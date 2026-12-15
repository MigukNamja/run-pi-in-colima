import assert from "node:assert/strict";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afksyncGit } from "./afksync-base.mjs";
import { runGateCommand, skipLineOf } from "./afksync-bounded.mjs";

export function defaultShapeGate() {
  const gate = {
    argv: ["bash", ".github/scripts/verify-local.sh", "--only", "health", "--strict"],
    timeoutSecs: 120,
  };
  assert(Array.isArray(gate.argv) && gate.argv.length > 0, `the default shape gate hands runShapeGate the command it runs — ${gate.argv[gate.argv.length - 1]} is not the whole of it — because an empty argv is what runShapeGate reads as a misconfigured gate and refuses the landing`);
  assert(Number.isInteger(gate.timeoutSecs) && gate.timeoutSecs > 0, `the default shape gate runs under a hard ${gate.timeoutSecs}s bound, which the kill path needs as a whole number of seconds above zero`);
  return gate;
}

export function shapeRepair({ hostBranch, branch, timedOut, timeoutSecs, error }) {
  assert(typeof hostBranch === "string", `shapeRepair tells the repair session what ${JSON.stringify(hostBranch)} the tree could not be shape-checked against, because nothing reached it`);
  assert(typeof timedOut === "boolean" || timedOut === undefined, `shapeRepair was told timedOut=${JSON.stringify(timedOut)}; the bound that killed the gate and the refusal it produced are different repairs, and the boundary's step result is what says which happened`);
  const why = timedOut
    ? `the shape gate exceeded the hard ${timeoutSecs}s bound and was killed — no unratified tree lands; raise the bound only if repowise is legitimately slow, never to wave the gate.`
    : error
      ? `the shape gate could not run (${error}) — the landing is refused until the gate can run (fail closed).`
      : `the shape gate refused — either this branch introduces or worsens a code-shape finding at high severity or above (repowise's finding lines, file:line included, are the output below), or the step could not run here: the gate runs the mirror --strict, so a missing tool FAILS with its install hint in the output below, never skips.`;
  return (
    `${why}\n` +
    `Re-run it by hand, exactly the command the boundary ran:\n` +
    `    VERIFY_BASE=$(git merge-base ${hostBranch} ${branch}) VERIFY_HEAD=${branch} bash .github/scripts/verify-local.sh --only health --strict\n` +
    `Fix the finding in the change and commit to ${branch} — the next boundary re-runs the gate and lands; nothing reached ${hostBranch}.`
  );
}

export function shapeMisconfigRefusal() {
  const refusal = {
    repair: "the shape gate is misconfigured (no command) — the tree cannot be shape-checked, so nothing lands (fail closed: an unchecked tree never lands).",
    mergeErr: null,
    detail: "shape gate misconfigured",
  };
  assert(refusal.repair.length > 0, `a misconfigured shape gate still tells the repair session what to do — ${JSON.stringify(refusal.repair)} — because the landing is refused and this string is all the run has to say about it`);
  assert(refusal.mergeErr === null && refusal.detail.length > 0, `a misconfigured shape gate never ran a merge, so the refusal carries no captured output (${refusal.mergeErr}) and is filed as ${JSON.stringify(refusal.detail)}`);
  return refusal;
}

export function shapeBaseOf({ root, branch, baseRef = "HEAD" }) {
  assert(typeof branch === "string" && branch.length > 0, `shapeBaseOf merges ${JSON.stringify(branch)} against ${JSON.stringify(baseRef)} under ${JSON.stringify(root)} to fix the base the shape gate judges; without a base it would judge the wrong tree`);
  const mb = afksyncGit(["merge-base", baseRef, branch], root);
  assert(typeof mb.stdout === "string", `git answered a ${typeof mb.stdout} stdout to the merge-base of ${branch} and ${baseRef}; an empty base refuses the gate rather than guessing one`);
  if (mb.status !== 0) return null;
  return (mb.stdout || "").trim() || null;
}

export function shapeSkipLine(text) {
  assert(typeof text === "string", `shapeSkipLine reads the gate's ${typeof text} log looking for a SKIP line; the gate's own capture is what says whether it ran`);
  const line = skipLineOf(text, (l) => l.trimStart().startsWith("SKIP "));
  assert(line === null || text.split("\n").includes(line), `shapeSkipLine found ${JSON.stringify(line)} in the gate's log; the refusal quotes this exact line, and a line the capture does not carry would send the repair session after output that never happened`);
  return line;
}

export function shapeSkipRefusal({ skipLine, captured }) {
  assert(typeof skipLine === "string" && skipLine.trim().length > 0, `shapeSkipRefusal quotes the skip line ${JSON.stringify(skipLine)}: a gate that exited 0 having skipped ran nothing, and the repair session needs the line that says so`);
  assert(typeof captured === "string", `shapeSkipRefusal carries the gate's ${typeof captured} capture as its mergeErr; the skip line is one line of it`);
  return {
    repair: `the shape gate exited 0 but its log carries a skip — a did-not-run outcome is a failure at a gate, never a pass (#543): the step must run --strict, where a missing tool refuses instead of skipping. The skip line:\n    ${skipLine.trim()}`,
    mergeErr: captured,
    detail: `shape gate skipped: ${skipLine.trim()}`,
  };
}

export function shapeFailRefusal({ r, gate, hostBranch, branch, captured }) {
  assert(Number.isInteger(r.status), `shapeFailRefusal records the gate's exit ${JSON.stringify(r.status)} on ${branch}; the shape gate runs --strict, where a missing tool fails rather than skips`);
  assert(typeof gate.timeoutSecs === "number", `shapeFailRefusal reports the ${JSON.stringify(gate.timeoutSecs)}s bound the shape gate ran under on ${hostBranch}`);
  return {
    repair: shapeRepair({ hostBranch, branch, timedOut: r.timedOut, timeoutSecs: gate.timeoutSecs, error: r.status === -1 ? r.error : null }),
    mergeErr: captured,
    detail: captured.trim() || `the shape gate exited ${r.status}`,
  };
}

export function shapeGateVerdict({ r, tail, gate, hostBranch, branch }) {
  assert(Number.isInteger(r.status), `shapeGateVerdict read exit ${JSON.stringify(r.status)} from the shape gate; anything but 0 is a refusal, and 0 with a skip is still one`);
  assert(typeof tail === "string", `shapeGateVerdict scanned the gate's ${typeof tail} capture for a skip line`);
  if (r.status !== 0) return shapeFailRefusal({ r, gate, hostBranch, branch, captured: tail });
  const skipLine = shapeSkipLine(tail);
  if (!skipLine) return null;
  return shapeSkipRefusal({ skipLine, captured: tail });
}

export async function runShapeGate({ root, branch, hostBranch, gate, baseRef = "HEAD" }) {
  assert(Array.isArray(gate.argv), `runShapeGate ran the shape gate ${JSON.stringify(gate.argv)}; the gate table hands it the mirror command, and an empty argv is the misconfiguration it refuses on`);
  assert(typeof root === "string" && root.length > 0, `runShapeGate shape-checks ${JSON.stringify(branch)} under ${JSON.stringify(root)}, writing its capture to tmp/ there`);
  if (!Array.isArray(gate.argv) || gate.argv.length === 0) return shapeMisconfigRefusal();
  const base = shapeBaseOf({ root, branch, baseRef });
  if (!base) return null;
  mkdirSync(join(root, "tmp"), { recursive: true });
  const stamp = `afk-shape-${process.pid}-${Date.now().toString(36)}`;
  const logPath = join(root, "tmp", `${stamp}.log`);
  try {
    const step = await runGateCommand({ cwd: root, argv: gate.argv, timeoutSecs: gate.timeoutSecs, logPath, env: { ...process.env, VERIFY_BASE: base, VERIFY_HEAD: branch } });
    return shapeGateVerdict({ ...step, gate, hostBranch, branch });
  } finally {
    rmSync(logPath, { force: true });
  }
}
