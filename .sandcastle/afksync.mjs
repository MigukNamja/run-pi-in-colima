// afksync.mjs — the runner's end-of-run sync (#188).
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
//   3. on success the staging branch is deleted — ONLY after the merge has
//      landed (the #162 ordering lesson), and with `-d` (refuses unmerged
//      branches; after a real fast-forward it cannot).
//   4. on refusal the failure is CLASSIFIED and the matching named repair
//      printed as a compact guide: dirty / mid-merge / locked / detached
//      come from re-running the shared preflight (its refusal IS the
//      classification); non-ff (main moved during the run) is detected from
//      the captured merge stderr. The runner NEVER stashes, resets, or
//      aborts on its own — the repair is the human's.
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

import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";

export const STAGING_BRANCH = "afk/staging";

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
      await onLanded({ preMergeHead, head, branch, hostBranch, deleted, commits, out });
    } catch (e) {
      out.write(`WARNING: the post-merge closure step threw (${e?.message ?? e}) — the merge has landed; a closure failure never fails the sync (the run-end report and the push straggler check surface what stayed open).\n`);
    }
  }
  return { outcome: "synced", kind: null, deleted, commits, detail: null, head, preMergeHead };
}
