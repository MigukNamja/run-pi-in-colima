// afksync.mjs — the runner's end-of-run sync (#188; #267 adds the gated
// non-ff reconcile merge).
//
// #188 replaces sandcastle's end-of-run merge-to-head with repo-owned code,
// so upstream's bare-catch SyncError (stderr swallowed, mattpocock/
// sandcastle#1053) is never reached. main.mts now runs
// `branchStrategy: { type: "branch", branch: "afk/staging" }` — sandcastle
// merges/keeps the run's commits on the staging branch INSIDE its worktree
// and never touches the host tree — and this module performs the sync after
// run() resolves:
//
//   1. the shared preflight AGAIN (`bash bin/lib/afksync.sh --preflight`) —
//      a tree dirtied during the run is the incident's exact shape (dirt
//      arose between the launch-time preflight and the end-of-run merge);
//      its named repair is relayed verbatim, never reworded — launcher and
//      runner share ONE definition of dirty/mid-merge/detached/locked, the
//      #189 rule. No TypeScript reimplementation of the checks (work order).
//   2. `git merge --ff-only afk/staging` with stderr CAPTURED (the upstream
//      bug was the swallow). ff-only cannot conflict and cannot leave a
//      mid-merge state — it either fast-forwards or refuses whole.
//   3. on a non-ff refusal (#267: main moved during the run — even a clean,
//      conflict-free merge was refused and stranded the run's commits), a
//      GATED reconcile merge runs before any handoff: a capability probe
//      (merge-tree --write-tree needs git ≥ 2.38) → a READ-ONLY pre-check
//      (`git merge-tree --write-tree`, exit 1 = true conflict, >1 = plumbing
//      error — only exit 0 proceeds, fail closed) → the merged tree must
//      pass the suite BEFORE landing: the result is materialized as a
//      throwaway probe merge commit (commit-tree — object-store plumbing
//      only, no ref update, no reset) checked out in a temp worktree under
//      tmp/ (gitignored, host-only; removed in a finally), deps installed,
//      `npm test` under a HARD timeout (AFK_TEST_TIMEOUT_SECS, default 600;
//      killed whole via its own process group, partial output captured) —
//      conflicts and suite reds/timeouts/cannot-runs refuse without ever
//      attempting the real merge (no untested tree ever lands). Only then
//      the real `git merge --no-ff` with a reconcile-style subject, hooks
//      active — a gate failure is a refusal, never bypassed, never
//      `--no-verify`. Failure cells: a merge that dies BEFORE MERGE_HEAD
//      exists (untracked collision, lock) leaves the tree unchanged — no
//      abort is attempted (there is no merge to abort); one that dies AFTER
//      (a hook/gate failure) is aborted first. Success flows the ONE synced
//      path (onLanded exactly once; the staging branch deleted only after
//      the merge has landed — the #162 ordering), and the log line says
//      "landed via a gated non-ff reconcile merge", never "fast-forwarded".
//      The harness's automated sync NEVER stashes, resets, force-merges, or
//      rebases — git's real stderr is always captured.
//   4. on refusal the failure is CLASSIFIED and the matching named repair
//      printed as a compact guide: dirty / mid-merge / locked / detached
//      come from re-running the shared preflight (its refusal IS the
//      classification); non-ff cells (conflict / suite red / capability /
//      plumbing / hook / pre-merge refusal) from the captured merge and
//      merge-tree stderr. The runner NEVER stashes, resets, or force-
//      merges on its own — the residual repair routes to a repair session
//      (merge main INTO staging, or rebase staging onto main — #267
//      directive 5) or, at a final boundary, the merge-blocked bug the
//      queue files (.sandcastle/afkqueue.mjs).
//
// The catch path (#188): run() wraps Effect.runPromise and rethrows, so a
// release failure after a successful run REJECTS run() and discards the
// result (mattpocock/sandcastle#1048). main.mts catches the rejection and
// calls endOfRunSync with deleteOnSuccess: false — commits ahead of the
// launcher's pinned base (AFKREPORT_BASE, the #181 pin bin/afk.sh exports;
// a direct main.mts invocation has no pin and falls back to HEAD) sync by
// the same path, and the staging branch is NEVER deleted there, success or
// not — the human inspects it.
//
// Evidence rule (the incident's branch-name mismatch): sandcastle's
// run()-header branch name and the real preserved worktree branch were two
// independent temp names. Everything here keys on the REAL ref — the fixed
// `afk/staging` via git rev-parse — never on a printed header string.
//
// Synchronous by design: every git call shells out synchronously, and the
// #189 lock's heartbeat lives on a worker thread precisely so a main thread
// stalled here keeps the lock fresh.
//
// Plain ESM, zero dependencies: imported by main.mts (through tsx) and by
// test/afksyncrunner.test.mjs (bare node) alike.

import { execFileSync, spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

export const STAGING_BRANCH = "afk/staging";

// The gated reconcile merge (#267) needs `merge-tree --write-tree` — git ≥
// 2.38. An older git degrades to the plain refusal (the guide names the
// missing capability); never a confusing plumbing error.
export const RECONCILE_MIN_GIT = "2.38";

// Never throws: { status, stdout, stderr } for any git exit.
function git(args, cwd) {
  try {
    // #263 RC-1: without an explicit stdio, node TEES a child's stderr to the
    // parent's stderr while ALSO capturing it — a failed git printed its raw
    // error once directly to the console and a second (indented) copy inside
    // the refusal. Piping all three streams keeps the console to what the
    // module itself prints; the capture (e.stderr) stays fully populated.
    const r = execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { status: 0, stdout: r, stderr: "" };
  } catch (e) {
    return { status: e.status ?? 1, stdout: e.stdout ?? "", stderr: e.stderr ?? String(e?.message ?? e) };
  }
}

// The shared preflight, exec'd (never re-derived). Returns { ok, stderr } —
// on refusal stderr is the module's named repair, relayed verbatim.
function preflight(syncPath, root) {
  try {
    // #263 RC-1: same stdio discipline as git() — a preflight refusal must
    // reach the console only through the refusal text, never as a raw dup.
    execFileSync("bash", [syncPath, "--preflight"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { ok: true, stderr: "" };
  } catch (e) {
    return { ok: false, stderr: (e?.stderr ?? "").trim() || String(e?.message ?? e) };
  }
}

// Classify a failed `git merge --ff-only` from its captured stderr. The
// state checks (dirty/mid-merge/locked/detached) are NOT here — they stay in
// afksync.sh (the caller re-runs the preflight first); this only recognizes
// the one failure the preflight cannot see: main moved during the run.
export function classifyMergeFailure(mergeStderr) {
  return /not possible to fast-forward|not a fast-forward/i.test(mergeStderr ?? "") ? "non-ff" : "unknown";
}

// Which tracker label the merge-blocked bug gets for a refusal kind (#267
// item 10 — a deliberate narrowing of directive 3): agent-actionable causes
// (conflict, suite red, hook failure) are repair-session work; environmental
// causes (dirty tracked host tree, lock, detached HEAD, untracked collision,
// an old git, a plumbing error) are the human's — an agent ticket whose only
// repair is "commit or stash the human's edits" would invite exactly the
// host-tree intrusion AGENTS.md forbids.
export function mergeBlockedLabel(kind) {
  switch (kind) {
    case "non-ff":
    case "suite":
    case "hook":
      return "ready-for-agent";
    default: // preflight / capability / plumbing / merge / unknown
      return "ready-for-human";
  }
}

// "git version 2.39.5" → [2, 39, 5]; unparseable → null (fail closed).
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

// The suite gate's injectable shape. Defaults: the same suite the human
// reconcile ran (`npm test` behind an `npm ci`), hard-bounded by
// AFK_TEST_TIMEOUT_SECS (default 600 — the wedged-suite circuit breaker,
// #267 directive 4). Tests inject tiny fakes; a gate missing `testArgv`
// refuses (the suite cannot run → nothing lands, fail closed).
export function defaultSuiteGate(env = process.env) {
  const n = Number.parseInt(env?.AFK_TEST_TIMEOUT_SECS ?? "", 10);
  return {
    gitVersion: null, // null → probe the real `git --version`
    installArgv: ["npm", "ci", "--no-audit", "--no-fund", "--loglevel=error"],
    testArgv: ["npm", "test"],
    timeoutSecs: Number.isFinite(n) && n > 0 ? n : 600,
  };
}

// Run argv with stdout+stderr captured to a FILE, under a HARD timeout. The
// child runs detached in its own process group, so a wedged suite (node
// --test spawns per-file children) is killed WHOLE on the bound — the
// launcher never hangs past it, and stdio to a file (never a pipe) means a
// survivor cannot stall the wait on a never-closing descriptor. Partial
// output stays in the file for the refusal's captured tail.
async function runBounded(cwd, argv, timeoutSecs, logPath) {
  let fd;
  try {
    fd = openSync(logPath, "a");
  } catch (e) {
    return { status: -1, timedOut: false, error: `cannot write ${logPath}: ${e?.message ?? e}` };
  }
  try {
    const child = spawn(argv[0], argv.slice(1), { cwd, stdio: ["ignore", fd, fd], detached: true });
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

// The reconcile merge's subject — the human reconcile's shape (precedents
// d4a9549, e31812e): "Reconcile afk/staging into main: #260 the work, #263
// more work". Refs come from the staged commits' own `#<n>:` subjects (first
// per issue); a subject with none degrades to a commit count.
export function reconcileSubject(root, branch, hostBranch, commitCount) {
  const head = `Reconcile ${branch} into ${hostBranch}`;
  const log = git(["log", "--reverse", "--format=%s", `${hostBranch}..${branch}`], root);
  const seen = new Set();
  const refs = [];
  for (const line of (log.stdout || "").split("\n")) {
    const m = line.match(/^#(\d+): ?(.*)$/);
    if (!m || seen.has(m[1])) continue;
    seen.add(m[1]);
    refs.push(m[2].trim() ? `#${m[1]} ${m[2].trim()}` : `#${m[1]}`);
  }
  if (refs.length === 0) return `${head} (${commitCount} commit${commitCount === 1 ? "" : "s"})`;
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
  return `${head}: ${s}${dropped ? " …" : ""}`;
}

// The compact guide (stderr). `repair` is either the module's verbatim named
// repair or the non-ff/unknown classification line; `mergeErr` is git's real
// captured stderr when a merge was attempted (the diagnosis gold the
// upstream wall used to swallow).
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

// The non-ff classification line — written in the module's guide vocabulary
// (test/afksyncrunner.test.mjs pins the shape: name both sides, merge by
// hand, never rebase/force).
export function nonFfRepair(hostBranch, branch = STAGING_BRANCH) {
  return (
    `main moved during the run — the merge is not a fast-forward. Compare the two sides ` +
    `(\`git log --oneline ${hostBranch}..${branch}\` vs \`git log --oneline ${branch}..${hostBranch}\`), ` +
    `then merge by hand; the runner never rebases or force-merges.`
  );
}

// The gated non-ff reconcile merge (#267). Runs ONLY on the non-ff
// classification — which is reachable only on a preflight-clean tree (the
// preflight ran before the merge and re-ran after its failure, before this
// is consulted), so the fallback never fires on a dirty tree. Steps: the
// capability probe → the read-only merge-tree pre-check (only exit 0
// proceeds) → the merged tree passes the suite in a throwaway worktree
// under a hard bound → the real `--no-ff` merge with hooks active. Returns
// { outcome: "synced", subject } on success, else a refusal cell:
//   capability — git < 2.38;  non-ff — true conflict (merge-tree exit 1);
//   plumbing — merge-tree/commit-tree/worktree failure;  suite — install
//   failure, suite red, or the hard bound hit;  hook — the real merge died
//   AFTER MERGE_HEAD existed (aborted);  merge — it died BEFORE (untracked
//   collision, lock; the tree is unchanged, there is no merge to abort).
async function reconcileNonFf({ root, branch, hostBranch, commits, gate }) {
  // 1. Capability probe — an older git degrades to the plain refusal; the
  //    guide names the missing capability instead of a plumbing wall.
  const version = (gate.gitVersion ?? git(["--version"], root).stdout ?? "").trim();
  if (!versionAtLeast(version)) {
    return {
      kind: "capability",
      repair:
        `the gated reconcile merge needs git ${RECONCILE_MIN_GIT}+ (merge-tree --write-tree); this host runs ${version || "an unparseable git"} — ` +
        `the runner will not attempt a merge it cannot pre-check. Upgrade git, or merge by hand.`,
      mergeErr: null,
      detail: `git too old for the reconcile fallback: ${version || "unknown"}`,
    };
  }
  // 2. Read-only pre-check: 0 → the tree oid of the exact merge result;
  //    1 → a true conflict; >1 → a plumbing error. Only 0 proceeds.
  const mt = git(["merge-tree", "--write-tree", "HEAD", branch], root);
  if (mt.status === 1) {
    return {
      kind: "non-ff",
      repair: nonFfRepair(hostBranch, branch),
      mergeErr: mt.stderr.trim() || "merge-tree reported a conflict between the two sides.",
      detail: mt.stderr.trim() || "merge-tree conflict",
    };
  }
  if (mt.status !== 0) {
    return {
      kind: "plumbing",
      repair:
        "the read-only merge pre-check (git merge-tree) failed — git's real output below is the diagnosis; " +
        "the runner will not attempt a real merge without a clean pre-check (fail closed).",
      mergeErr: mt.stderr,
      detail: mt.stderr.trim(),
    };
  }
  const tree = (mt.stdout || "").split("\n")[0].trim();

  // 3. The merged tree must pass the suite BEFORE landing — no untested tree
  //    ever reaches the host branch. Materialize the result as a throwaway
  //    probe merge commit (object-store plumbing only — no ref update, no
  //    reset) checked out in a temp worktree under tmp/ (gitignored,
  //    host-only; removed in the finally). Any gate failure refuses with the
  //    captured output; the residual is a repair session (or, at a final
  //    boundary, the queue's merge-blocked bug).
  const probe = git(["commit-tree", tree, "-p", "HEAD", "-p", branch, "-m", `suite-gate probe: merged tree of ${branch} (never referenced by any branch)`], root);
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
    if (Array.isArray(gate.installArgv) && gate.installArgv.length > 0) {
      const inst = await runBounded(wt, gate.installArgv, gate.timeoutSecs, logPath);
      if (inst.status !== 0) {
        return {
          kind: "suite",
          repair:
            `dependency install for the merged-tree suite gate failed${inst.timedOut ? ` (killed at the hard ${gate.timeoutSecs}s bound)` : ""} — the suite cannot run host-side, so the tree cannot be tested and nothing lands (fail closed). Captured output below.`,
          mergeErr: tailOf(logPath),
          detail: `merged-tree install failed: ${inst.error ?? ""}`.trim(),
        };
      }
    }
    const test = await runBounded(wt, gate.testArgv, gate.timeoutSecs, logPath);
    if (test.status !== 0) {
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
  } finally {
    git(["worktree", "remove", "--force", wt], root);
    rmSync(wt, { recursive: true, force: true });
    rmSync(logPath, { force: true });
  }

  // 4. The real merge — hooks active, a gate failure is a refusal, never
  //    bypassed, never --no-verify. Failure cells: (a) died BEFORE
  //    MERGE_HEAD exists (untracked collision, lock) → the tree is
  //    unchanged; there is no merge to abort (merge --abort would itself
  //    error). (b) died AFTER (a pre-merge-commit gate failure) → abort,
  //    then refuse. Either way: no MERGE_HEAD, the staging branch intact,
  //    the host branch at its original tip.
  const subject = reconcileSubject(root, branch, hostBranch, commits);
  const real = git(["merge", "--no-ff", "-m", subject, branch], root);
  if (real.status !== 0) {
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
  return { outcome: "synced", subject, via: "reconcile" };
}

// endOfRunSync — the one entry point. Returns a structured result; the
// caller decides exit codes (refusal → 1; the catch path exits non-zero
// regardless because the run itself rejected).
//
//   outcome "synced":           the merge landed (or was already up to date);
//                               `deleted` says whether the branch was removed
//                               (never on the catch path); `head` and
//                               `preMergeHead` carry the boundary's before/after
//                               shas for the closure derivation (#260).
//   outcome "nothing-to-sync":  no staging branch, or nothing ahead of the
//                               pinned base (catch path: the run rejected
//                               before committing). The branch is left alone.
//   outcome "refused":          preflight or merge refused; `kind` + `detail`
//                               carry the classification, the guide is on
//                               stderr, the branch survives in every case.
//
// onLanded (#260): the boundary closure hook. It fires ONLY on success paths
// (the merge landed — the one place the merge result is known, so issue
// closes can name the merge sha), never on refusals. It is awaited; a throw
// is downgraded to a warning — the sync outcome is already final and a
// closure failure must never fail a landed sync (the tracker still-open
// state is surfaced by the run-end report and the push straggler check).
export async function endOfRunSync({
  repoRoot = resolve(import.meta.dirname, ".."),
  branch = STAGING_BRANCH,
  base = process.env.AFKREPORT_BASE ?? "",
  deleteOnSuccess = true,
  onLanded = null,
  suiteGate = defaultSuiteGate(),
  out = process.stderr,
} = {}) {
  const root = resolve(repoRoot);
  const syncPath = join(root, "bin", "lib", "afksync.sh");
  const hostBranch = (git(["rev-parse", "--abbrev-ref", "HEAD"], root).stdout || "").trim() || "HEAD";

  // 1. The shared preflight — the tree may have been dirtied DURING the run
  //    (the incident's exact shape). Its refusal is the classification.
  const pre = preflight(syncPath, root);
  if (!pre.ok) {
    printRefusal({ branch, hostBranch, repair: pre.stderr, mergeErr: null, out });
    return { outcome: "refused", kind: "preflight", deleted: false, commits: 0, detail: pre.stderr };
  }

  // The staging branch must exist to be synced (a run that committed nothing
  // never creates it).
  const haveBranch = git(["rev-parse", "--verify", "--quiet", branch], root);
  if (haveBranch.status !== 0) {
    return { outcome: "nothing-to-sync", kind: null, deleted: false, commits: 0, detail: null };
  }

  // Catch-path shortcut: sync exactly the commits ahead of the pinned base
  // (#181's pin; HEAD is the fallback when no launcher pinned one). Nothing
  // ahead → the run rejected before committing; no merge, no delete.
  if (!deleteOnSuccess) {
    const count = git(["rev-list", "--count", `${base || "HEAD"}..${branch}`], root);
    if (count.status !== 0 || parseInt((count.stdout || "0").trim(), 10) === 0) {
      return { outcome: "nothing-to-sync", kind: null, deleted: false, commits: 0, detail: null };
    }
  }
  const commits = parseInt((git(["rev-list", "--count", `HEAD..${branch}`], root).stdout || "0").trim(), 10) || 0;
  // The boundary's landed base (#260): main's tip immediately before the
  // merge — the derivation's rev-list anchor, captured here where the merge
  // result is known rather than reconstructed by the caller afterwards.
  const preMergeHead = (git(["rev-parse", "HEAD"], root).stdout || "").trim() || null;

  // 2. The merge, stderr captured (the upstream bug was the swallow).
  const merge = git(["merge", "--ff-only", branch], root);
  if (merge.status !== 0) {
    // 4. Classify: the module's checks first (a race may have dirtied or
    //    locked the tree between the preflight and the merge), then the one
    //    failure the preflight cannot see.
    const re = preflight(syncPath, root);
    if (!re.ok) {
      printRefusal({ branch, hostBranch, repair: re.stderr, mergeErr: merge.stderr, out });
      return { outcome: "refused", kind: "preflight", deleted: false, commits, detail: re.stderr };
    }
    const kind = classifyMergeFailure(merge.stderr);
    if (kind === "non-ff") {
      // #267: the refusal is one input to a fallback attempt, not the end —
      // main moving during the run is the ROUTINE case, and a clean,
      // conflict-free merge must land without a human. The gated reconcile
      // is tried exactly once; every refusal cell below leaves no MERGE_HEAD,
      // the staging branch intact, and the host branch at its original tip.
      let rec;
      try {
        rec = await reconcileNonFf({ root, branch, hostBranch, commits, gate: suiteGate });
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
        return { outcome: "refused", kind: rec.kind, deleted: false, commits, detail: rec.detail };
      }
      // The reconcile merge IS the landing: flow through the one success
      // path, but word the log line truthfully — never "fast-forwarded".
      let deleted = false;
      if (deleteOnSuccess) {
        const del = git(["branch", "-d", branch], root);
        if (del.status === 0) deleted = true;
        else out.write(`WARNING: the merge landed but deleting ${branch} failed — \n${del.stderr.trim()}\n`);
      }
      out.write(
        deleted
          ? `AFK sync: ${branch} landed on ${hostBranch} via a gated non-ff reconcile merge (merged-tree suite green; ${commits} commit${commits === 1 ? "" : "s"}); staging branch deleted.\n`
          : `AFK sync: ${branch} landed on ${hostBranch} via a gated non-ff reconcile merge (merged-tree suite green; ${commits} commit${commits === 1 ? "" : "s"}); staging branch KEPT (catch path — inspect before deleting).\n`,
      );
      const head = (git(["rev-parse", "HEAD"], root).stdout || "").trim() || null;
      if (typeof onLanded === "function") {
        try {
          await onLanded({ preMergeHead, head, branch, hostBranch, deleted, commits, via: "reconcile", out });
        } catch (e) {
          out.write(`WARNING: the post-merge closure step threw (${e?.message ?? e}) — the merge has landed; a closure failure never fails the sync (the run-end report and the push straggler check surface what stayed open).\n`);
        }
      }
      return { outcome: "synced", kind: null, deleted, commits, detail: null, head, preMergeHead, via: "reconcile" };
    }
    const repair = kind === "non-ff" ? nonFfRepair(hostBranch, branch) : "the merge failed for an unrecognized reason — git's real output below is the diagnosis; work through the steps under it by hand.";
    printRefusal({ branch, hostBranch, repair, mergeErr: merge.stderr, out });
    return { outcome: "refused", kind, deleted: false, commits, detail: merge.stderr };
  }

  // 3. Success. The branch dies only after the merge has landed (#162's
  //    ordering), and only on the resolve path (the catch path NEVER
  //    deletes — the human inspects it). `-d` refuses unmerged branches;
  //    after a real fast-forward it cannot fail — a failure is a warning,
  //    never a failed run (the work is already on the host branch).
  let deleted = false;
  if (deleteOnSuccess) {
    const del = git(["branch", "-d", branch], root);
    if (del.status === 0) deleted = true;
    else out.write(`WARNING: the merge landed but deleting ${branch} failed — \n${del.stderr.trim()}\n`);
  }
  out.write(
    deleted
      ? `AFK sync: ${branch} fast-forwarded into ${hostBranch} (${commits} commit${commits === 1 ? "" : "s"}); staging branch deleted.\n`
      : `AFK sync: ${branch} fast-forwarded into ${hostBranch} (${commits} commit${commits === 1 ? "" : "s"}); staging branch KEPT (catch path — inspect before deleting).\n`,
  );
  const head = (git(["rev-parse", "HEAD"], root).stdout || "").trim() || null;
  if (typeof onLanded === "function") {
    try {
      await onLanded({ preMergeHead, head, branch, hostBranch, deleted, commits, via: "ff", out });
    } catch (e) {
      out.write(`WARNING: the post-merge closure step threw (${e?.message ?? e}) — the merge has landed; a closure failure never fails the sync (the run-end report and the push straggler check surface what stayed open).\n`);
    }
  }
  return { outcome: "synced", kind: null, deleted, commits, detail: null, head, preMergeHead, via: "ff" };
}
