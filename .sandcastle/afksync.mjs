
import { execFileSync, spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

export const STAGING_BRANCH = "afk/staging";

export const RECONCILE_MIN_GIT = "2.38";

function git(args, cwd) {
  try {
    const r = execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { status: 0, stdout: r, stderr: "" };
  } catch (e) {
    return { status: e.status ?? 1, stdout: e.stdout ?? "", stderr: e.stderr ?? String(e?.message ?? e) };
  }
}

function preflight(syncPath, root) {
  try {
    execFileSync("bash", [syncPath, "--preflight"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { ok: true, stderr: "" };
  } catch (e) {
    return { ok: false, stderr: (e?.stderr ?? "").trim() || String(e?.message ?? e) };
  }
}

export function classifyMergeFailure(mergeStderr) {
  return /not possible to fast-forward|not a fast-forward/i.test(mergeStderr ?? "") ? "non-ff" : "unknown";
}

export function mergeBlockedLabel(kind) {
  switch (kind) {
    case "non-ff":
    case "suite":
    case "shape":
    case "hook":
      return "ready-for-agent";
    default:
      return "ready-for-human";
  }
}

export function parseGitVersion(v) {
  const m = String(v ?? "").match(/(\d+)\.(\d+)(?:\.(\d+))?/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)] : null;
}

export function versionAtLeast(v, min = RECONCILE_MIN_GIT) {
  const a = parseGitVersion(v);
  const b = parseGitVersion(min);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return true;
}

export function defaultSuiteGate(env = process.env) {
  const n = Number.parseInt(env?.AFK_TEST_TIMEOUT_SECS ?? "", 10);
  return {
    gitVersion: null,
    installArgv: ["npm", "ci", "--no-audit", "--no-fund", "--loglevel=error"],
    testArgv: ["npm", "test"],
    timeoutSecs: Number.isFinite(n) && n > 0 ? n : 600,
  };
}

async function runBounded(cwd, argv, timeoutSecs, logPath, env = undefined) {
  let fd;
  try {
    fd = openSync(logPath, "a");
  } catch (e) {
    return { status: -1, timedOut: false, error: `cannot write ${logPath}: ${e?.message ?? e}` };
  }
  try {
    const child = spawn(argv[0], argv.slice(1), { cwd, stdio: ["ignore", fd, fd], detached: true, ...(env ? { env } : {}) });
    return await new Promise((res) => {
      let settled = false;
      let timedOut = false;
      let timer = null;
      const finish = (r) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        res(r);
      };
      timer = setTimeout(() => {
        timedOut = true;
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          try {
            child.kill("SIGKILL");
          } catch {}
        }
      }, timeoutSecs * 1000);
      child.on("error", (e) => finish({ status: -1, timedOut, error: String(e?.message ?? e) }));
      child.on("exit", (code, signal) => finish({ status: signal ? -1 : (code ?? -1), timedOut, error: null }));
    });
  } finally {
    try {
      closeSync(fd);
    } catch {}
  }
}

function tailOf(logPath, maxLines = 40) {
  try {
    return readFileSync(logPath, "utf8").trimEnd().split("\n").slice(-maxLines).join("\n");
  } catch {
    return "(no captured output)";
  }
}

export function defaultShapeGate() {
  return {
    argv: ["bash", ".github/scripts/verify-local.sh", "--only", "health"],
    timeoutSecs: 120,
  };
}

function shapeRepair({ hostBranch, branch, timedOut, timeoutSecs, error }) {
  const why = timedOut
    ? `the shape gate exceeded the hard ${timeoutSecs}s bound and was killed — no unratified tree lands; raise the bound only if repowise is legitimately slow, never to wave the gate.`
    : error
      ? `the shape gate could not run (${error}) — the landing is refused until the gate can run (fail closed).`
      : `the shape gate refused — this branch introduces or worsens a code-shape finding at high severity or above (repowise's finding lines, file:line included, are the output below).`;
  return (
    `${why}\n` +
    `Re-run it by hand, exactly the command the boundary ran:\n` +
    `    VERIFY_BASE=$(git merge-base ${hostBranch} ${branch}) VERIFY_HEAD=${branch} bash .github/scripts/verify-local.sh --only health\n` +
    `Fix the finding in the change and commit to ${branch} — the next boundary re-runs the gate and lands; nothing reached ${hostBranch}.`
  );
}

async function runShapeGate({ root, branch, hostBranch, gate, out }) {
  if (!Array.isArray(gate.argv) || gate.argv.length === 0) {
    return {
      repair: "the shape gate is misconfigured (no command) — the tree cannot be shape-checked, so nothing lands (fail closed: an unchecked tree never lands).",
      mergeErr: null,
      detail: "shape gate misconfigured",
    };
  }
  const mb = git(["merge-base", "HEAD", branch], root);
  if (mb.status !== 0) return null;
  const base = (mb.stdout || "").trim();
  if (!base) return null;
  mkdirSync(join(root, "tmp"), { recursive: true });
  const stamp = `afk-shape-${process.pid}-${Date.now().toString(36)}`;
  const logPath = join(root, "tmp", `${stamp}.log`);
  try {
    const r = await runBounded(root, gate.argv, gate.timeoutSecs, logPath, { ...process.env, VERIFY_BASE: base, VERIFY_HEAD: branch });
    const captured = tailOf(logPath);
    if (r.status === 0) {
      const skipLine = captured.split("\n").find((l) => l.includes("SKIP health"));
      if (skipLine) {
        out.write(
          `==> The AFK run's sync skipped the shape gate — ${skipLine.trim()} — the landing proceeds; shape debt stays unratcheted on this host (ADR-0032).\n`,
        );
      }
      return null;
    }
    return {
      repair: shapeRepair({ hostBranch, branch, timedOut: r.timedOut, timeoutSecs: gate.timeoutSecs, error: r.status === -1 ? r.error : null }),
      mergeErr: captured,
      detail: captured.trim() || `the shape gate exited ${r.status}`,
    };
  } finally {
    rmSync(logPath, { force: true });
  }
}

function ticketRefsFromLog(log) {
  const seen = new Set();
  const refs = [];
  for (const line of (log.stdout || "").split("\n")) {
    const m = line.match(/^#(\d+): ?(.*)$/);
    if (!m || seen.has(m[1])) continue;
    seen.add(m[1]);
    refs.push(m[2].trim() ? `#${m[1]} ${m[2].trim()}` : `#${m[1]}`);
  }
  return refs;
}

function boundedSubjectList(refs) {
  let s = "";
  let dropped = false;
  for (const r of refs) {
    const next = s ? `${s}, ${r}` : r;
    if (next.length > 240) {
      dropped = true;
      break;
    }
    s = next;
  }
  return { s, dropped };
}

export function reconcileSubject(root, branch, hostBranch, commitCount) {
  const head = `Reconcile ${branch} into ${hostBranch}`;
  const log = git(["log", "--reverse", "--format=%s", `${hostBranch}..${branch}`], root);
  const refs = ticketRefsFromLog(log);
  if (refs.length === 0) return `${head} (${commitCount} commit${commitCount === 1 ? "" : "s"})`;
  const { s, dropped } = boundedSubjectList(refs);
  return `${head}: ${s}${dropped ? " …" : ""}`;
}

export function printRefusal({ branch, hostBranch, repair, mergeErr, out = process.stderr }) {
  const lines = [
    `==> The AFK run's end-of-run sync refused — this run's commits are safe on the staging branch (${branch}).`,
    "",
    ...repair.split("\n").map((l) => `    ${l}`),
  ];
  if (mergeErr && mergeErr.trim()) {
    lines.push("", "    git's real output (captured, not swallowed):", ...mergeErr.trimEnd().split("\n").map((l) => `    ${l}`));
  }
  lines.push(
    "",
    "    The runner never stashes, resets, or aborts on its own — the repair is yours.",
    "    To land this run's work once the tree is repaired:",
    `        git merge --ff-only ${branch}`,
    `    Then remove the staging branch — only after the merge has landed:`,
    `        git branch -d ${branch}`,
    `    The run-end report attributes only what reached ${hostBranch}; the rest stays on ${branch}.`,
    "",
  );
  out.write(lines.join("\n"));
}

export function nonFfRepair(hostBranch, branch = STAGING_BRANCH) {
  return (
    `main moved during the run — the merge is not a fast-forward. Compare the two sides ` +
    `(\`git log --oneline ${hostBranch}..${branch}\` vs \`git log --oneline ${branch}..${hostBranch}\`), ` +
    `then merge by hand; the runner never rebases or force-merges.`
  );
}

function checkCapability({ root, gate }) {
  const version = (gate.gitVersion ?? git(["--version"], root).stdout ?? "").trim();
  if (versionAtLeast(version)) return null;
  return {
    kind: "capability",
    repair:
      `the gated reconcile merge needs git ${RECONCILE_MIN_GIT}+ (merge-tree --write-tree); this host runs ${version || "an unparseable git"} — ` +
      `the runner will not attempt a merge it cannot pre-check. Upgrade git, or merge by hand.`,
    mergeErr: null,
    detail: `git too old for the reconcile fallback: ${version || "unknown"}`,
  };
}

function probeMergedTree({ root, branch, hostBranch }) {
  const mt = git(["merge-tree", "--write-tree", "HEAD", branch], root);
  if (mt.status === 1) {
    return {
      tree: null,
      refusal: {
        kind: "non-ff",
        repair: nonFfRepair(hostBranch, branch),
        mergeErr: mt.stderr.trim() || "merge-tree reported a conflict between the two sides.",
        detail: mt.stderr.trim() || "merge-tree conflict",
      },
    };
  }
  if (mt.status !== 0) {
    return {
      tree: null,
      refusal: {
        kind: "plumbing",
        repair:
          "the read-only merge pre-check (git merge-tree) failed — git's real output below is the diagnosis; " +
          "the runner will not attempt a real merge without a clean pre-check (fail closed).",
        mergeErr: mt.stderr,
        detail: mt.stderr.trim(),
      },
    };
  }
  return { tree: (mt.stdout || "").split("\n")[0].trim(), refusal: null };
}

async function installMergedDeps({ wt, gate, logPath }) {
  if (!Array.isArray(gate.installArgv) || gate.installArgv.length === 0) return null;
  const inst = await runBounded(wt, gate.installArgv, gate.timeoutSecs, logPath);
  if (inst.status === 0) return null;
  return {
    kind: "suite",
    repair:
      `dependency install for the merged-tree suite gate failed${inst.timedOut ? ` (killed at the hard ${gate.timeoutSecs}s bound)` : ""} — the suite cannot run host-side, so the tree cannot be tested and nothing lands (fail closed). Captured output below.`,
    mergeErr: tailOf(logPath),
    detail: `merged-tree install failed: ${inst.error ?? ""}`.trim(),
  };
}

async function runMergedSuite({ wt, gate, logPath }) {
  const test = await runBounded(wt, gate.testArgv, gate.timeoutSecs, logPath);
  if (test.status === 0) return null;
  return {
    kind: "suite",
    repair:
      test.timedOut
        ? `the merged tree's suite run exceeded the hard ${gate.timeoutSecs}s bound (AFK_TEST_TIMEOUT_SECS) and was killed — no untested tree ever lands; the captured partial output is below. Raise AFK_TEST_TIMEOUT_SECS only if the suite is legitimately slow, never to wave the gate.`
        : "the merged tree's suite run failed in the throwaway worktree — no untested tree ever lands; the captured output is below. Residual: a repair session (merge main INTO the staging branch, or rebase the staging branch onto main — suite green either way).",
    mergeErr: tailOf(logPath),
    detail: `merged-tree suite ${test.timedOut ? "timed out" : "failed"}: ${test.error ?? ""}`.trim(),
  };
}

function gateProgressLine({ branch, hostBranch, gate }) {
  return (
    `==> The AFK run's sync is testing the merged tree before landing — ${branch} is ahead of ${hostBranch} and the merge is not a fast-forward; ` +
    `dependency install + the suite run in a throwaway worktree, up to ${gate.timeoutSecs}s each, output captured (silence here is expected).\n`
  );
}

export const LANDING_GATES = [
  {
    id: "shape",
    option: "shapeGate",
    phase: "pre-ff",
    judges: "the staging branch's own diff — merge-base(host branch, afk/staging)...afk/staging — against the repowise health ratchet: code-shape findings at high severity or above, worsened rather than absolute (ADR-0042)",
    executor: "bash .github/scripts/verify-local.sh --only health, with VERIFY_BASE=<merge-base> and VERIFY_HEAD=afk/staging",
    boundSecs: 120,
    refusalKind: "shape",
    defaults: () => defaultShapeGate(),
    run: runShapeGate,
  },
  {
    id: "suite",
    option: "suiteGate",
    phase: "reconcile",
    judges: "the merged tree — the staging branch merged into the host branch, materialized as a throwaway probe commit and temp worktree — against the full test suite (ADR-0014's gate ③)",
    executor: "npm ci --no-audit --no-fund --loglevel=error, then npm test, cwd = the throwaway worktree",
    boundSecs: 600,
    refusalKind: "suite",
    defaults: (env) => defaultSuiteGate(env),
    run: gateMergedTree,
  },
];

function gatesForPhase(phase) {
  return LANDING_GATES.filter((gate) => gate.phase === phase);
}

function resolveGateConfigs(options) {
  return new Map(LANDING_GATES.map((gate) => [gate.id, options[gate.option] ?? gate.defaults()]));
}

async function runPhaseGates({ phase, gateConfigs, args, out }) {
  for (const gate of gatesForPhase(phase)) {
    const refusal = await gate.run({ ...args, gate: gateConfigs.get(gate.id), out });
    if (refusal) return { gate, refusal };
  }
  return null;
}

async function gateMergedTree({ root, tree, gate, branch, hostBranch, out }) {
  const probe = git(
    ["commit-tree", tree, "-p", "HEAD", "-p", branch, "-m", `suite-gate probe: merged tree of ${branch} (never referenced by any branch)`],
    root,
  );
  if (probe.status !== 0 || !(probe.stdout || "").trim()) {
    return {
      kind: "plumbing",
      repair: "materializing the merged tree for the suite gate (git commit-tree) failed — git's real output below; no merge was attempted.",
      mergeErr: probe.stderr,
      detail: probe.stderr.trim(),
    };
  }
  const probeSha = probe.stdout.trim();
  mkdirSync(join(root, "tmp"), { recursive: true });
  const wtBase = `afk-reconcile-${process.pid}-${Date.now().toString(36)}`;
  const wt = join(root, "tmp", wtBase);
  const logPath = join(root, "tmp", `${wtBase}.log`);
  try {
    const add = git(["worktree", "add", "--detach", wt, probeSha], root);
    if (add.status !== 0) {
      return {
        kind: "plumbing",
        repair: "checking out the merged tree into a throwaway worktree failed — git's real output below; no merge was attempted.",
        mergeErr: add.stderr,
        detail: add.stderr.trim(),
      };
    }
    if (!Array.isArray(gate.testArgv) || gate.testArgv.length === 0) {
      return {
        kind: "suite",
        repair: "the suite gate is misconfigured (no test command) — the merged tree cannot be tested host-side, so nothing lands (fail closed: no untested tree ever lands).",
        mergeErr: null,
        detail: "suite gate misconfigured",
      };
    }
    out.write(gateProgressLine({ branch, hostBranch, gate }));
    const installed = await installMergedDeps({ wt, gate, logPath });
    if (installed) return installed;
    return await runMergedSuite({ wt, gate, logPath });
  } finally {
    git(["worktree", "remove", "--force", wt], root);
    rmSync(wt, { recursive: true, force: true });
    rmSync(logPath, { force: true });
  }
}

function performMerge({ root, branch, hostBranch, commits }) {
  const subject = reconcileSubject(root, branch, hostBranch, commits);
  const real = git(["merge", "--no-ff", "-m", subject, branch], root);
  if (real.status === 0) return null;
  const mid = git(["rev-parse", "-q", "--verify", "MERGE_HEAD"], root);
  if (mid.status === 0) {
    git(["merge", "--abort"], root);
    const stillMid = git(["rev-parse", "-q", "--verify", "MERGE_HEAD"], root);
    return {
      kind: "hook",
      repair:
        "the reconcile merge was refused after it started (a pre-merge-commit gate failed — most likely the gitleaks scan) and was aborted; git's real output is below. " +
        "Never bypass the gate (--no-verify): the secret-scan CI workflow remains the floor.",
      mergeErr: real.stderr + (stillMid.status === 0 ? "\nWARNING: MERGE_HEAD survived the abort — finish or undo the merge by hand." : ""),
      detail: real.stderr.trim(),
    };
  }
  return {
    kind: "merge",
    repair:
      "the reconcile merge refused before it started (an untracked file would be overwritten, or a git lock is held) — nothing was merged and the tree is unchanged; " +
      "git's real output below is the diagnosis. Clear the named collision or lock, then re-run the launcher.",
    mergeErr: real.stderr,
    detail: real.stderr.trim(),
  };
}

async function reconcileNonFf({ root, branch, hostBranch, commits, gateConfigs, out }) {
  const capability = checkCapability({ root, gate: gateConfigs.get("suite") });
  if (capability) return capability;
  const probed = probeMergedTree({ root, branch, hostBranch });
  if (probed.refusal) return probed.refusal;
  const phases = await runPhaseGates({ phase: "reconcile", gateConfigs, args: { root, tree: probed.tree, branch, hostBranch }, out });
  if (phases) return phases.refusal;
  const merged = performMerge({ root, branch, hostBranch, commits });
  if (merged) return merged;
  return { outcome: "synced", via: "reconcile" };
}

function nothingToSyncResult() {
  return { outcome: "nothing-to-sync", kind: null, deleted: false, commits: 0, detail: null };
}

function refusedResult(kind, commits, detail) {
  return { outcome: "refused", kind, deleted: false, commits, detail };
}

function syncedResult({ deleted, commits, head, preMergeHead, via }) {
  return { outcome: "synced", kind: null, deleted, commits, detail: null, head, preMergeHead, via };
}

function deleteStagingBranch({ root, branch, out }) {
  const del = git(["branch", "-d", branch], root);
  if (del.status === 0) return true;
  out.write(`WARNING: the merge landed but deleting ${branch} failed — \n${del.stderr.trim()}\n`);
  return false;
}

function landedSummaryLine({ via, branch, hostBranch, commits }) {
  return via === "ff"
    ? `AFK sync: ${branch} fast-forwarded into ${hostBranch} (${commits} commit${commits === 1 ? "" : "s"})`
    : `AFK sync: ${branch} landed on ${hostBranch} via a gated non-ff reconcile merge (merged-tree suite green; ${commits} commit${commits === 1 ? "" : "s"})`;
}

function landedStatusLine({ deleted, landed }) {
  return deleted
    ? `${landed}; staging branch deleted.\n`
    : `${landed}; staging branch KEPT (catch path — inspect before deleting).\n`;
}

async function callOnLanded({ onLanded, preMergeHead, head, branch, hostBranch, deleted, commits, via, out }) {
  if (typeof onLanded !== "function") return;
  try {
    await onLanded({ preMergeHead, head, branch, hostBranch, deleted, commits, via, out });
  } catch (e) {
    out.write(`WARNING: the post-merge closure step threw (${e?.message ?? e}) — the merge has landed; a closure failure never fails the sync (the run-end report and the push straggler check surface what stayed open).\n`);
  }
}

async function land({ root, branch, hostBranch, deleteOnSuccess, onLanded, out, commits, preMergeHead, via }) {
  const deleted = deleteOnSuccess ? deleteStagingBranch({ root, branch, out }) : false;
  const landed = landedSummaryLine({ via, branch, hostBranch, commits });
  out.write(landedStatusLine({ deleted, landed }));
  const head = headOrNull(root);
  await callOnLanded({ onLanded, preMergeHead, head, branch, hostBranch, deleted, commits, via, out });
  return syncedResult({ deleted, commits, head, preMergeHead, via });
}

function revCount(root, range) {
  return parseInt((git(["rev-list", "--count", range], root).stdout || "0").trim(), 10) || 0;
}

function headOrNull(root) {
  return (git(["rev-parse", "HEAD"], root).stdout || "").trim() || null;
}

function baseRangeHasCommits({ root, base, branch }) {
  const count = git(["rev-list", "--count", `${base || "HEAD"}..${branch}`], root);
  return count.status === 0 && parseInt((count.stdout || "0").trim(), 10) !== 0;
}

function boundaryState({ root, branch, base, deleteOnSuccess }) {
  const haveBranch = git(["rev-parse", "--verify", "--quiet", branch], root);
  if (haveBranch.status !== 0) return null;
  if (!deleteOnSuccess && !baseRangeHasCommits({ root, base, branch })) return null;
  return {
    commits: revCount(root, `HEAD..${branch}`),
    preMergeHead: headOrNull(root),
  };
}

async function reconcileFailedFf({ root, syncPath, branch, hostBranch, commits, preMergeHead, gateConfigs, out, merge, deleteOnSuccess, onLanded }) {
  const re = preflight(syncPath, root);
  if (!re.ok) {
    printRefusal({ branch, hostBranch, repair: re.stderr, mergeErr: merge.stderr, out });
    return refusedResult("preflight", commits, re.stderr);
  }
  const kind = classifyMergeFailure(merge.stderr);
  if (kind !== "non-ff") {
    const repair = "the merge failed for an unrecognized reason — git's real output below is the diagnosis; work through the steps under it by hand.";
    printRefusal({ branch, hostBranch, repair, mergeErr: merge.stderr, out });
    return refusedResult(kind, commits, merge.stderr);
  }
  let rec;
  try {
    rec = await reconcileNonFf({ root, branch, hostBranch, commits, gateConfigs, out });
  } catch (e) {
    rec = {
      kind: "unknown",
      repair: `the gated reconcile merge failed unexpectedly (${e?.message ?? e}) — the host branch was left untouched; the refusal stands.`,
      mergeErr: null,
      detail: String(e?.message ?? e),
    };
  }
  if (rec.outcome !== "synced") {
    printRefusal({ branch, hostBranch, repair: rec.repair, mergeErr: rec.mergeErr, out });
    return refusedResult(rec.kind, commits, rec.detail);
  }
  return land({ root, branch, hostBranch, deleteOnSuccess, onLanded, out, commits, preMergeHead, via: "reconcile" });
}

export async function endOfRunSync(options = {}) {
  const {
    repoRoot = resolve(import.meta.dirname, ".."),
    branch = STAGING_BRANCH,
    base = process.env.AFKREPORT_BASE ?? "",
    deleteOnSuccess = true,
    onLanded = null,
    out = process.stderr,
  } = options;
  const gateConfigs = resolveGateConfigs(options);
  const root = resolve(repoRoot);
  const syncPath = join(root, "bin", "lib", "afksync.sh");
  const hostBranch = (git(["rev-parse", "--abbrev-ref", "HEAD"], root).stdout || "").trim() || "HEAD";

  const pre = preflight(syncPath, root);
  if (!pre.ok) {
    printRefusal({ branch, hostBranch, repair: pre.stderr, mergeErr: null, out });
    return refusedResult("preflight", 0, pre.stderr);
  }

  const state = boundaryState({ root, branch, base, deleteOnSuccess });
  if (!state) return nothingToSyncResult();
  const { commits, preMergeHead } = state;

  if (commits > 0) {
    const phases = await runPhaseGates({ phase: "pre-ff", gateConfigs, args: { root, branch, hostBranch }, out });
    if (phases) {
      printRefusal({ branch, hostBranch, repair: phases.refusal.repair, mergeErr: phases.refusal.mergeErr, out });
      return refusedResult(phases.gate.refusalKind, commits, phases.refusal.detail);
    }
  }

  const merge = git(["merge", "--ff-only", branch], root);
  if (merge.status === 0) {
    return land({ root, branch, hostBranch, deleteOnSuccess, onLanded, out, commits, preMergeHead, via: "ff" });
  }
  return reconcileFailedFf({ root, syncPath, branch, hostBranch, commits, preMergeHead, gateConfigs, out, merge, deleteOnSuccess, onLanded });
}
