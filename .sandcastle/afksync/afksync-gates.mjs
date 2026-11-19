import { resolve } from "node:path";
import { git } from "./afksync-base.mjs";
import { runCoverageGate } from "./afksync-coveragegate.mjs";
import { defaultCoverageGate } from "./afksync-coveragerefusal.mjs";
import { gateDeepTest } from "./afksync-deepgate.mjs";
import { defaultFreeIdsGate, runFreeIdsGate } from "./afksync-freeids.mjs";
import { defaultDeepGate } from "./afksync-deeprecord.mjs";
import { defaultImageOwnershipGate, runImageOwnershipGate } from "./afksync-imageown.mjs";
import { defaultRunpathGate, runRunpathGate } from "./afksync-runpath.mjs";
import { defaultShapeGate, runShapeGate } from "./afksync-shape.mjs";
import { defaultSuiteGate } from "./afksync-suitecfg.mjs";
import { gateWholeTree } from "./afksync-wholetree.mjs";

export const LANDING_GATES = [
  {
    id: "imageownership",
    option: "imageOwnershipGate",
    phase: "pre-ff",
    judges: "the staging branch's own diff — merge-base(host branch, afk/staging)...afk/staging — against the human-only image path set: the image definitions and their templates, the build machinery and smoke batteries, and the two image pins — no unattended session's diff may touch them, because a landed edit triggers a host docker build (root, build-time egress) at the next launch (#651)",
    executor: "node .github/scripts/humanonlygate.mjs check, over the set declared in .github/scripts/human-only-paths.json — the boundary appends --base <merge-base> and --head afk/staging; the commit-time half runs check --staged from .githooks/pre-commit",
    boundSecs: 30,
    refusalKind: "capability",
    defaults: () => defaultImageOwnershipGate(),
    run: runImageOwnershipGate,
  },
  {
    id: "runpath",
    option: "runpathGate",
    phase: "pre-ff",
    judges: "the AFK run path — bin/afk.sh --preflight, then the sandbox setup — under the kernel egress deny (unshare netns, docker --network none), which must succeed with nothing reachable but loopback; the named endpoints and the named exception (the setup's npm ci, until the image bake) are data in .github/scripts/runpath-egress-allowlist.json (#894)",
    executor: "node .github/scripts/egress-deny.mjs runpath --strict --root <repo>",
    boundSecs: 300,
    refusalKind: "capability",
    defaults: () => defaultRunpathGate(),
    run: runRunpathGate,
  },
  {
    id: "shape",
    option: "shapeGate",
    phase: "pre-ff",
    judges: "the staging branch's own diff — merge-base(host branch, afk/staging)...afk/staging — against the repowise health ratchet: code-shape findings at high severity or above, worsened rather than absolute",
    executor: "bash .github/scripts/verify-local.sh --only health --strict, with VERIFY_BASE=<merge-base> and VERIFY_HEAD=afk/staging",
    boundSecs: 120,
    refusalKind: "shape",
    defaults: () => defaultShapeGate(),
    run: runShapeGate,
  },
  {
    id: "suite",
    option: "suiteGate",
    phase: "publish",
    judges: "the whole tree of the publishable head — the staging branch's tip when the boundary can fast-forward, the staging branch rebased onto the host branch's tip (the throwaway rebase worktree; the rebase path) when main has moved and the rebase is clean, the staging branch merged into the host branch (the throwaway probe commit + temp worktree) when the reconcile lands it — against the landing battery, strictly (the non-ff path; mandatory before every landing since #541)",
    executor: "bin/lib/safeinstall.sh host ci --no-audit --no-fund --loglevel=error, then CI=true npm run verify -- --all --strict, cwd = the throwaway worktree",
    boundSecs: 600,
    refusalKind: "suite",
    defaults: (env) => defaultSuiteGate(env),
    run: gateWholeTree,
  },
  {
    id: "freeids",
    option: "freeIdsGate",
    phase: "publish",
    judges: "the free identifiers of the publishable tree's judged .mjs set (#874) — the same set the changed-line coverage gate judges, whole not diffed: every identifier a module reads must be declared in it, imported by it, or provided by the runtime (ECMAScript and Node globals; `require`, `module`, `exports`, `__dirname` and `__filename` are not names an ES module has), because a module split can leave a moved line pointing at a helper the new module never imported, and the ReferenceError fires only on the branch that uses it; an unparsable module refuses too",
    executor: "node --expose-internals afk-run/src/freeids.mjs --root <repo> --head <tree> --json <verdict>, the acorn bundled in node as the parser (no dependency is added; a node without it exits 2 and refuses, never passes)",
    boundSecs: 30,
    refusalKind: "freeids",
    defaults: (env) => defaultFreeIdsGate(env),
    run: runFreeIdsGate,
  },
  {
    id: "coverage",
    option: "coverageGate",
    phase: "publish",
    judges: "the landing's own changed lines — git diff -U0 --no-renames of the same publishable tree the whole-tree gate just tested against the base the publish diffs (the host branch's tip; the frozen main tip on the rebase path) — against #640's rule: every added candidate line must carry a DA count >= 1 in the capture, where a candidate line is an added line that is neither blank nor brace-only, and the judged set is `\".mjs\" only` — tracked .mjs outside test/, node_modules/, fixtures/, dist/ and coverage/ segments and outside vito/front-end/, with a .sandcastle/ twin remapped to its source twin (the same set harness/lib/v8tolcov.mjs emits); the capture is first key-verified against the judged tree itself (#663) — every SF path must resolve inside the judged tree and every judged file's measured span must fit the tree's own file, so a record grown over a different tree or worktree refuses unmeasured, never scored; hand-written shell outside bin/ has no measured basis at the boundary and refuses unmeasured",
    executor: "node afk-run/src/diffcov.mjs --root <repo> --base <base> --head <tree> --lcov <capture> --json <verdict>, scored against .sandcastle/logs/coverage-capture/<tree>.info — the js-lcov.info the whole-tree gate's capture (node .github/scripts/suite-guard.mjs over the nine suite globs under NODE_V8_COVERAGE in the same throwaway worktree, converted by node harness/lib/v8tolcov.mjs) wrote for exactly this tree; a missing or stale capture refuses, never passes (measured-only)",
    boundSecs: 30,
    refusalKind: "coverage",
    defaults: (env) => defaultCoverageGate(env),
    run: runCoverageGate,
  },
  {
    id: "deep",
    option: "deepGate",
    phase: "publish",
    judges: "the host full system test (rung 4 of the verification ladder) over the publishable tree — real provisioning with RPI_E2E=1 bash test/e2e/smoke.sh — when the publish takes the run's distinct landed tickets to the AFK_DEEP_MIN_TICKETS threshold (default 5) or the .sandcastle/deepRequired marker stands (written at the threshold, cleared only by a pass against the publishable head, so a crash, a timeout, a failed repair, or a restart keeps it)",
    executor: "RPI_E2E=1 bash test/e2e/smoke.sh, cwd = a throwaway worktree at the publishable tree (the whole-tree gate's mechanics), no dependency install — the smoke is bash + docker and provisions its own fixture",
    boundSecs: 1800,
    refusalKind: "deep",
    defaults: (env) => defaultDeepGate(env),
    run: gateDeepTest,
  },
];

export function gatesForPhase(phase) {
  return LANDING_GATES.filter((gate) => gate.phase === phase);
}

export function resolveGateConfigs(options) {
  return new Map(LANDING_GATES.map((gate) => [gate.id, options[gate.option] ?? gate.defaults()]));
}

export async function runPhaseGates({ phase, gateConfigs, args, out }) {
  for (const gate of gatesForPhase(phase)) {
    const refusal = await gate.run({ ...args, gate: gateConfigs.get(gate.id), out });
    if (refusal) return { gate, refusal };
  }
  return null;
}

export function suiteGateMisconfigRefusal(gate) {
  if (Array.isArray(gate.testArgv) && gate.testArgv.length > 0) return null;
  return {
    kind: "suite",
    repair: "the whole-tree gate is misconfigured (no test command) — the tree cannot be tested host-side, so nothing lands (fail closed: no untested tree ever lands).",
    mergeErr: null,
    detail: "suite gate misconfigured",
  };
}
