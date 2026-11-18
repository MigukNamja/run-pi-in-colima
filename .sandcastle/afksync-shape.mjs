import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { git } from "./afksync-base.mjs";
import { runGateCommand, skipLineOf } from "./afksync-bounded.mjs";

export function defaultShapeGate() {
  return {
    argv: ["bash", ".github/scripts/verify-local.sh", "--only", "health", "--strict"],
    timeoutSecs: 120,
  };
}

export function shapeRepair({ hostBranch, branch, timedOut, timeoutSecs, error }) {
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
  return {
    repair: "the shape gate is misconfigured (no command) — the tree cannot be shape-checked, so nothing lands (fail closed: an unchecked tree never lands).",
    mergeErr: null,
    detail: "shape gate misconfigured",
  };
}

export function shapeBaseOf({ root, branch, baseRef = "HEAD" }) {
  const mb = git(["merge-base", baseRef, branch], root);
  if (mb.status !== 0) return null;
  return (mb.stdout || "").trim() || null;
}

export function shapeSkipLine(text) {
  return skipLineOf(text, (l) => l.trimStart().startsWith("SKIP "));
}

export function shapeSkipRefusal({ skipLine, captured }) {
  return {
    repair: `the shape gate exited 0 but its log carries a skip — a did-not-run outcome is a failure at a gate, never a pass (#543): the step must run --strict, where a missing tool refuses instead of skipping. The skip line:\n    ${skipLine.trim()}`,
    mergeErr: captured,
    detail: `shape gate skipped: ${skipLine.trim()}`,
  };
}

export function shapeFailRefusal({ r, gate, hostBranch, branch, captured }) {
  return {
    repair: shapeRepair({ hostBranch, branch, timedOut: r.timedOut, timeoutSecs: gate.timeoutSecs, error: r.status === -1 ? r.error : null }),
    mergeErr: captured,
    detail: captured.trim() || `the shape gate exited ${r.status}`,
  };
}

export function shapeGateVerdict({ r, tail, gate, hostBranch, branch }) {
  if (r.status !== 0) return shapeFailRefusal({ r, gate, hostBranch, branch, captured: tail });
  const skipLine = shapeSkipLine(tail);
  if (!skipLine) return null;
  return shapeSkipRefusal({ skipLine, captured: tail });
}

export async function runShapeGate({ root, branch, hostBranch, gate, baseRef = "HEAD" }) {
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
