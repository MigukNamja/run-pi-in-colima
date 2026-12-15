import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runQueue } from "../../src/afkqueue.mjs";
import { classifyMergeFailure, endOfRunSync, nonFfRepair, printRefusal, STAGING_BRANCH } from "../../src/afksync.mjs";
import { queueSource } from "../afkqueue/queuesource.mjs";
import { MAIN_MTS, OUTCOME_MJS, AFK_TPL, AFK_SH, BRANCH, makeAfksyncrunnerFixture, collector, runSync, greenGate, stderrOf } from "./afksyncrunner-kit.mjs";

test("catch path with nothing ahead of the pinned base: nothing to reconcile, branch untouched", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    const base = h.rev("main");
    h.git(["branch", BRANCH, base]);
    const { r } = await runSync(h, { deleteOnSuccess: false, base });
    assert.equal(r.outcome, "nothing-to-sync", "the run rejected before committing — nothing to reconcile");
    assert.ok(h.rev(BRANCH), "the branch survives");
  } finally {
    h.cleanup();
  }
});

test("catch path with no branch at all (run rejected before any commit): nothing to reconcile", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    const { r } = await runSync(h, { deleteOnSuccess: false, base: h.rev("main") });
    assert.equal(r.outcome, "nothing-to-sync");
  } finally {
    h.cleanup();
  }
});

test("catch path without a pinned base (direct main.mts invocation): falls back to HEAD", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    const tip = h.commitOn();
    const { r } = await runSync(h, { deleteOnSuccess: false, base: "", suiteGate: greenGate });
    assert.equal(r.outcome, "synced", `stderr: ${stderrOf(r)}`);
    assert.equal(r.deleted, false);
    assert.equal(h.rev("main"), tip);
  } finally {
    h.cleanup();
  }
});

test("classifyMergeFailure: recognizes only the fast-forward refusal — everything else is unknown", () => {
  assert.equal(classifyMergeFailure("fatal: Not possible to fast-forward, aborting."), "non-ff");
  assert.equal(classifyMergeFailure("error: The following untracked working tree files would be overwritten by merge"), "unknown");
  assert.equal(classifyMergeFailure(""), "unknown");
});

test("the non-ff repair speaks the guide's vocabulary: both log ranges named, merge by hand, no auto-repair", () => {
  const line = nonFfRepair("main");
  assert.match(line, /git log --oneline main\.\.afk\/staging/);
  assert.match(line, /git log --oneline afk\/staging\.\.main/);
  assert.match(line, /merge by hand/);
  assert.match(line, /never force-merges/, "the boundary's own rebase is sanctioned — the ban is on force-merges and on rewriting main");
  assert.doesNotMatch(line, /never rebases/);
});

test("printRefusal: a merge failure carries git's real captured output — never swallowed", () => {
  const c = collector();
  printRefusal({
    branch: BRANCH,
    hostBranch: "main",
    repair: nonFfRepair("main"),
    mergeErr: "fatal: Not possible to fast-forward, aborting.",
    out: c.stream,
  });
  const text = c.text();
  assert.match(text, /Not possible to fast-forward/);
  assert.match(text, /commits are safe on staging/);
  assert.match(text, /git merge --ff-only afk\/staging/);
});

test("main.mts wiring (#260): the queue loop is wired; the staging branch + sync live in afkqueue", () => {
  const src = readFileSync(MAIN_MTS, "utf8");
  const queueSrc = queueSource() + "\n" + readFileSync(OUTCOME_MJS, "utf8");
  assert.match(src, /queueResult = await runQueue\(\{/, "main.mts must hand the loop over to afkqueue.mjs");
  assert.match(src, /process\.exit\(queueResult\.exitCode\);/, "main.mts must exit with runQueue's exit code");
  assert.match(queueSrc, /branchStrategy: \{ type: "branch", branch: STAGING_BRANCH \}/, "sandcastle must commit onto afk/staging in its worktree, never merge-to-head");
  assert.doesNotMatch(src + "\n" + queueSrc, /merge-to-head/, "the upstream merge-to-head strategy must be gone (#1053's SyncError wall)");
  assert.match(queueSrc, /from "\.\/afksync\.mjs"/, "afkqueue.mjs must import the runner sync module (the boundary moved inside the loop)");
  assert.match(queueSrc, /deleteOnSuccess: true/, "the landed-boundary sync deletes the branch after the merge");
  assert.match(queueSrc, /deleteOnSuccess: false/, "the reconcile paths (rejected run / errored turn) never delete");
  assert.match(queueSrc, /AFK run rejected/, "run() rejections must be caught and surfaced (upstream #1048)");
});

test("afkqueue wiring: the errored-turn exit (#18) is deferred until after the sync", () => {
  const src = queueSource(["afkq/afkq-settings.mjs", "afkq/afkq-guards.mjs", "afkq/afkq-runaction.mjs"]); const outSrc = readFileSync(OUTCOME_MJS, "utf8");
  const guardAt = src.indexOf("async function finalTurnError(");
  const turnErrAt = src.indexOf("if (turnError) {");
  const routeAt = src.indexOf('return { next: "failed", stopReason: "errored final turn"', turnErrAt);
  const failedFnAt = outSrc.indexOf("async function landFailedSessionWork(");
  const syncAt = outSrc.indexOf("await endOfRunSync({ ...syncArgs, deleteOnSuccess: false });", failedFnAt);
  const loopAt = src.indexOf("await failedSessionOutcome({");
  assert.ok(
    guardAt > -1 && turnErrAt > -1 && routeAt > -1 && failedFnAt > -1 && syncAt > -1 && loopAt > -1,
    "the #18 detection, the errored-turn branch, its deferred-sync route and the shared no-delete sync must all exist",
  );
  assert.ok(turnErrAt < routeAt, "the errored-turn branch routes into the deferred-sync decision");
  assert.ok(failedFnAt < syncAt, "the no-delete sync lives in the shared failed-session decision, which runs after the guard");
  assert.ok(loopAt > guardAt, "the loop hands a failed session to the shared decision instead of exiting inline");
  assert.match(
    outSrc.slice(failedFnAt, failedFnAt + 700),
    /if \(mode !== "ticket"\) state\.repairFailures\+\+;/,
    "the cleanup still counts a failed repair attempt when its own sync refuses",
  );
  assert.doesNotMatch(src, /stopReason === "error"\)\s*\{\s*\n\s*console\.error[^\n]+\n\s*process\.exit/, "the guard must not exit inside the detection loop anymore");
});

test("main.mts wiring: the launch guard (#189) still runs before the queue loop", () => {
  const src = readFileSync(MAIN_MTS, "utf8");
  const guardAt = src.indexOf("await startupGuard(");
  const runAt = src.indexOf("queueResult = await runQueue({");
  assert.ok(guardAt > -1 && runAt > -1 && guardAt < runAt, "the #189 guard (shared preflight + single-flight lock) must run BEFORE the queue loop");
});

test("launcher wiring: the pinned base is exported to the child (tpl and committed launcher in lockstep)", () => {
  for (const f of [AFK_TPL, AFK_SH]) {
    const src = readFileSync(f, "utf8");
    const pinAt = src.indexOf("afkreport_pin_base");
    const expAt = src.indexOf("export AFKREPORT_BASE");
    assert.ok(pinAt > -1, `${f}: the #181 pin must exist`);
    assert.ok(expAt > pinAt, `${f}: AFKREPORT_BASE must be exported AFTER it is pinned — the runner's catch path reconciles against the launch-time pin, not a recomputed one`);
  }
});
