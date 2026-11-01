// #188 — the runner's end-of-run sync (.sandcastle/afksync.mjs), tmp-clone
// based the afklive/afklock way.
//
// Since #260 the boundary lives inside the queue loop (.sandcastle/
// afkqueue.mjs): main.mts is a thin launcher that hands run() to runQueue,
// and afkqueue commits each session onto afk/staging (branchStrategy
// { type: "branch", branch: STAGING_BRANCH } — sandcastle never touches the
// host tree), then after run() resolves it re-runs the shared preflight,
// merges --ff-only with stderr captured, and deletes the staging branch
// only after the merge has landed (#162's ordering). A rejected run()
// reconciles from the staging branch and NEVER deletes the branch.
//
// Asserted here, against real git in tmp clones (the module execs the
// COMMITTED bin/lib/afksync.sh copied into each fixture — one definition of
// the state checks, never a TS reimplementation): the ff-only happy path;
// already-up-to-date; the nothing-to-sync shapes (no branch / nothing ahead
// of the pinned base); the refusal classification matrix (dirty /
// mid-merge / non-ff — the first two via the module's own named repair,
// relayed verbatim and compared byte-for-byte against a direct CLI run in
// the same tree); catch-reconcile with the branch surviving; the
// merge-then-delete ordering; and the main.mts/launcher wiring pins.
// #263 RC-1: execFileSync without an explicit stdio tees a child's stderr to
// the parent's stderr while ALSO capturing it — a failed git/preflight used
// to print its raw error once directly on the console and a second
// (indented) copy inside the refusal. The RC-1 cases below run the module in
// a CHILD node process so the parent's stderr is observable: the console
// must carry only what the module itself prints (raw duplicates at column 0
// are the leak), and the captures (e.stderr) must stay fully populated — the
// refusal embeds git's real output and the non-ff classification depends on it.
//
// Misses: the real runner (the module is tested directly, bare node); a
// mid-merge race between the preflight and the merge (single-threaded
// caller — the re-check ordering is pinned by the dirty-after-preflight
// shape instead); upstream's worktree behavior (branch strategy is a
// string pin on main.mts, not a live sandcastle call).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { classifyMergeFailure, endOfRunSync, nonFfRepair, printRefusal, STAGING_BRANCH } from "../.sandcastle/afksync.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const AFKSYNC_SH = resolve(ROOT, "bin", "lib", "afksync.sh");
const MAIN_MTS = resolve(ROOT, ".sandcastle", "main.mts");
const QUEUE_MTS = resolve(ROOT, ".sandcastle", "afkqueue.mjs");
const AFK_TPL = resolve(ROOT, "bin", "lib", "tpl", "afk.sh.tpl");
const AFK_SH = resolve(ROOT, "bin", "afk.sh");
const BRANCH = STAGING_BRANCH;

// A tmp clone with the committed module in place (the runner execs
// <root>/bin/lib/afksync.sh), one base commit, and helpers.
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "afksynrunner-"));
  const sh = (args) => spawnSync("bash", ["-c", args], { cwd: dir, encoding: "utf8" });
  const git = (args) => spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  sh("mkdir -p bin/lib .sandcastle");
  // bin/ is fixture machinery (the exec'd module), never run content — a
  // gitignored dir keeps `git add -A` from tracking it (a checkout back to
  // main would otherwise DELETE the copied module: it exists only on the
  // staging branch).
  writeFileSync(join(dir, ".gitignore"), "bin/\n.sandcastle/\n");
  copyFileSync(AFKSYNC_SH, join(dir, "bin", "lib", "afksync.sh"));
  const init = git(["init", "-q", "-b", "main"]);
  assert.equal(init.status, 0, init.stderr);
  git(["config", "user.email", "t@t"]);
  git(["config", "user.name", "t"]);
  writeFileSync(join(dir, "base.txt"), "base\n");
  git(["add", "base.txt"]);
  git(["commit", "-q", "-m", "base"]);
  return {
    dir,
    git,
    sh,
    // branch tip sha (or null when the branch does not exist)
    rev: (ref) => {
      const r = git(["rev-parse", "--verify", "--quiet", ref]);
      return r.status === 0 ? r.stdout.trim() : null;
    },
    // one commit directly on the staging branch, touching a fresh file so
    // no state can conflict
    commitOn: (file = null) => {
      git(["checkout", "-q", "-B", BRANCH]);
      writeFileSync(join(dir, file ?? `f-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.txt`), "work\n");
      git(["add", "-A"]);
      git(["commit", "-q", "-m", "agent work"]);
      const tip = git(["rev-parse", "HEAD"]).stdout.trim();
      git(["checkout", "-q", "main"]);
      return tip;
    },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

// Collect the module's stderr instead of the process's.
function collector() {
  const chunks = [];
  return { stream: { write: (s) => chunks.push(s) }, text: () => chunks.join("") };
}

async function runSync(h, opts = {}) {
  const c = collector();
  const r = await endOfRunSync({ repoRoot: h.dir, out: c.stream, ...opts });  // #260: the sync (and its onLanded closure hook) is async
  return { r, stderr: c.text() };
}

// --- the merge itself -----------------------------------------------------------

test("ff-only happy path: the staging branch lands on main and is deleted, only after the merge", async () => {
  const h = fixture();
  try {
    const base = h.rev("main");
    const tip = h.commitOn();
    assert.notEqual(tip, base);
    const { r, stderr } = await runSync(h);
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
    assert.equal(r.deleted, true, "the resolve path deletes the staging branch after the merge landed");
    assert.equal(r.kind, null);
    assert.ok(r.commits >= 1);
    assert.equal(h.rev("main"), tip, "main fast-forwarded to the branch tip");
    assert.equal(h.rev(BRANCH), null, "the branch is gone");
    assert.match(stderr, /AFK sync: .*fast-forwarded into main/);
    assert.match(stderr, /staging branch deleted/);
  } finally {
    h.cleanup();
  }
});

test("already up to date: a staging branch at main syncs as a no-op and is deleted", async () => {
  const h = fixture();
  try {
    const base = h.rev("main");
    h.git(["branch", BRANCH, base]); // exists, holds nothing new
    const { r } = await runSync(h);
    assert.equal(r.outcome, "synced");
    assert.equal(r.commits, 0);
    assert.equal(r.deleted, true, "'Already up to date' is a successful merge — the branch dies after it");
    assert.equal(h.rev(BRANCH), null);
  } finally {
    h.cleanup();
  }
});

test("no staging branch: nothing to sync, nothing deleted, no guide", async () => {
  const h = fixture();
  try {
    const { r, stderr } = await runSync(h);
    assert.equal(r.outcome, "nothing-to-sync");
    assert.equal(r.deleted, false);
    assert.equal(stderr, "", "a silent no-op must not print a refusal guide");
  } finally {
    h.cleanup();
  }
});

// --- the refusal classification matrix ------------------------------------------

test("dirty tree (dirtied during the run): the module's named repair relayed VERBATIM, branch survives", async () => {
  const h = fixture();
  try {
    h.commitOn();
    writeFileSync(join(h.dir, "base.txt"), "dirtied during the run\n"); // tracked, uncommitted
    const { r, stderr } = await runSync(h);
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "preflight");
    assert.equal(r.deleted, false);
    assert.ok(h.rev(BRANCH), "the staging branch must survive every refusal");
    // one-definition proof: the relayed repair IS the module's own bytes
    const direct = spawnSync("bash", [AFKSYNC_SH, "--preflight"], { cwd: h.dir, encoding: "utf8" });
    assert.equal(direct.status, 1);
    assert.ok(stderr.includes(direct.stderr.trim()), `the relay must carry the module's named repair verbatim\nguide:\n${stderr}\nmodule:\n${direct.stderr}`);
    assert.match(stderr, /uncommitted changes in this clone/);
    // the compact guide's frame
    assert.match(stderr, /commits are safe on the staging branch/);
    assert.match(stderr, /git merge --ff-only afk\/staging/);
    assert.match(stderr, /git branch -d afk\/staging/);
    assert.match(stderr, /never stashes, resets, or aborts on its own/);
  } finally {
    h.cleanup();
  }
});

test("mid-merge (MERGE_HEAD left by an interactive session): classified via the shared preflight, branch survives", async () => {
  const h = fixture();
  try {
    h.commitOn();
    // leave the clone mid-merge: diverge and merge without committing
    h.git(["checkout", "-q", "-b", "side", "main"]);
    writeFileSync(join(h.dir, "base.txt"), "side\n");
    h.git(["commit", "-qam", "side work"]);
    h.git(["checkout", "-q", "main"]);
    writeFileSync(join(h.dir, "base.txt"), "main\n");
    h.git(["commit", "-qam", "main work"]);
    const m = h.git(["merge", "--no-commit", "--no-ff", "side"]);
    assert.ok(m.status !== 0 || h.rev("MERGE_HEAD"), "fixture must be mid-merge");
    assert.ok(h.rev("MERGE_HEAD"), "MERGE_HEAD must be set");
    const { r, stderr } = await runSync(h);
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "preflight");
    assert.match(stderr, /a merge is already in progress/);
    assert.ok(h.rev(BRANCH), "the staging branch must survive every refusal");
  } finally {
    h.cleanup();
  }
});

test("non-ff (main moved during the run): classified from the captured merge stderr, git's real output shown, branch survives", async () => {
  const h = fixture();
  try {
    const base = h.rev("main");
    const tip = h.commitOn(); // forked from base
    // main moves during the "run"
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const { r, stderr } = await runSync(h);
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "non-ff", `stderr: ${stderr}`);
    assert.equal(r.deleted, false);
    assert.ok(h.rev(BRANCH), "the staging branch must survive every refusal");
    assert.match(stderr, /Not possible to fast-forward/, "git's real captured stderr must reach the guide");
    assert.match(stderr, /main moved during the run/);
    assert.match(stderr, new RegExp(`git log --oneline main\\.\\.${BRANCH.replace("/", "\\/")}`));
    assert.match(stderr, new RegExp(`git log --oneline ${BRANCH.replace("/", "\\/")}\\.\\.\\.?`));
    assert.match(stderr, /merge by hand/);
    assert.match(stderr, /never rebases or force-merges/);
  } finally {
    h.cleanup();
  }
});

// --- #263 RC-1: the parent's stderr carries the refusal ONCE, never the raw
// child-stream dup; the captures stay populated -------------------------------

function runSyncInChild(h) {
  const f = join(h.dir, "sync-child.mjs");
  writeFileSync(f, `import { endOfRunSync } from ${JSON.stringify(resolve(ROOT, ".sandcastle", "afksync.mjs"))};
const r = await endOfRunSync({ repoRoot: process.argv[2] });
process.stdout.write(JSON.stringify(r));
`);
  const r = spawnSync(process.execPath, [f, h.dir], { cwd: h.dir, encoding: "utf8" });
  rmSync(f, { force: true });
  assert.equal(r.status, 0, `child failed: ${r.stderr}`);
  return { result: JSON.parse(r.stdout), stderr: r.stderr };
}

const countOf = (s, re) => (s.match(re) ?? []).length;

test("#263 RC-1 preflight refusal: the named repair reaches the parent's stderr exactly once (indented), never raw; e.stderr stays populated", async () => {
  const h = fixture();
  try {
    h.commitOn();
    writeFileSync(join(h.dir, "base.txt"), "dirtied during the run\n");
    const { result, stderr } = runSyncInChild(h);
    assert.equal(result.outcome, "refused");
    assert.equal(result.kind, "preflight");
    // the capture stays populated: the module's refusal relay carries the
    // preflight's named repair verbatim (indented), exactly once
    assert.ok(result.detail.includes("uncommitted changes in this clone"), `detail: ${result.detail}`);
    assert.equal(countOf(stderr, /end-of-run sync refused/g), 1, `refusal header once, whole stderr:\n${stderr}`);
    assert.equal(countOf(stderr, /uncommitted changes in this clone/g), 1, `the repair appears once, whole stderr:\n${stderr}`);
    assert.match(stderr, /^ {4}uncommitted changes in this clone/m, "the one occurrence is the guide's indented relay");
    assert.doesNotMatch(stderr, /^uncommitted changes in this clone/m, "the raw child-stream dup at column 0 is the #263 leak — gone");
  } finally {
    h.cleanup();
  }
});

test("#263 RC-1 non-ff refusal: git's real output reaches the parent's stderr exactly once (indented), never raw; the classification still works", async () => {
  const h = fixture();
  try {
    h.commitOn(); // forked from base
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const { result, stderr } = runSyncInChild(h);
    assert.equal(result.outcome, "refused");
    assert.equal(result.kind, "non-ff", "the classification proves merge stderr stayed captured");
    assert.equal(countOf(stderr, /fatal: Not possible to fast-forward/g), 1, `git's real output once, whole stderr:\n${stderr}`);
    assert.match(stderr, /^ {4}fatal: Not possible to fast-forward/m, "the one occurrence is the guide's indented relay");
    assert.doesNotMatch(stderr, /^fatal: /m, "the raw child-stream dup at column 0 is the #263 leak — gone");
  } finally {
    h.cleanup();
  }
});

// --- the catch path -------------------------------------------------------------

test("catch-reconcile: a rejected run's commits sync by the same path and the branch is NEVER deleted", async () => {
  const h = fixture();
  try {
    const base = h.rev("main"); // == AFKREPORT_BASE the launcher pinned
    const tip = h.commitOn();
    const { r, stderr } = await runSync(h, { deleteOnSuccess: false, base });
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
    assert.equal(r.deleted, false, "the catch path must never delete the branch — even on success");
    assert.equal(h.rev("main"), tip, "the commits landed on main");
    assert.equal(h.rev(BRANCH), tip, "the staging branch survives for inspection");
    assert.match(stderr, /staging branch KEPT/);
  } finally {
    h.cleanup();
  }
});

test("catch path with nothing ahead of the pinned base: nothing to reconcile, branch untouched", async () => {
  const h = fixture();
  try {
    const base = h.rev("main");
    h.git(["branch", BRANCH, base]); // exists, but base..branch is empty
    const { r } = await runSync(h, { deleteOnSuccess: false, base });
    assert.equal(r.outcome, "nothing-to-sync", "the run rejected before committing — nothing to reconcile");
    assert.ok(h.rev(BRANCH), "the branch survives");
  } finally {
    h.cleanup();
  }
});

test("catch path with no branch at all (run rejected before any commit): nothing to reconcile", async () => {
  const h = fixture();
  try {
    const { r } = await runSync(h, { deleteOnSuccess: false, base: h.rev("main") });
    assert.equal(r.outcome, "nothing-to-sync");
  } finally {
    h.cleanup();
  }
});

test("catch path without a pinned base (direct main.mts invocation): falls back to HEAD", async () => {
  const h = fixture();
  try {
    const tip = h.commitOn();
    const { r } = await runSync(h, { deleteOnSuccess: false, base: "" });
    assert.equal(r.outcome, "synced", `stderr: ${stderrOf(r)}`);
    assert.equal(r.deleted, false);
    assert.equal(h.rev("main"), tip);
  } finally {
    h.cleanup();
  }
});
const stderrOf = (r) => r.detail ?? "";

// --- classification helper + guide vocabulary -----------------------------------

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
  assert.match(line, /never rebases or force-merges/);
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
  assert.match(text, /commits are safe on the staging branch/);
  assert.match(text, /git merge --ff-only afk\/staging/);
});

// --- wiring pins ----------------------------------------------------------------

test("main.mts wiring (#260): the queue loop is wired; the staging branch + sync live in afkqueue", () => {
  const src = readFileSync(MAIN_MTS, "utf8");
  const queueSrc = readFileSync(QUEUE_MTS, "utf8");
  assert.match(src, /const queueResult = await runQueue\(\{/, "main.mts must hand the loop over to afkqueue.mjs");
  assert.match(src, /process\.exit\(queueResult\.exitCode\);/, "main.mts must exit with runQueue's exit code");
  assert.match(queueSrc, /branchStrategy: \{ type: "branch", branch: STAGING_BRANCH \}/, "sandcastle must commit onto afk/staging in its worktree, never merge-to-head");
  assert.doesNotMatch(src + "\n" + queueSrc, /merge-to-head/, "the upstream merge-to-head strategy must be gone (#1053's SyncError wall)");
  assert.match(queueSrc, /from "\.\/afksync\.mjs"/, "afkqueue.mjs must import the runner sync module (the boundary moved inside the loop)");
  assert.match(queueSrc, /deleteOnSuccess: true/, "the landed-boundary sync deletes the branch after the merge");
  assert.match(queueSrc, /deleteOnSuccess: false/, "the reconcile paths (rejected run / errored turn) never delete");
  assert.match(queueSrc, /AFK run rejected/, "run() rejections must be caught and surfaced (upstream #1048)");
});

test("afkqueue wiring: the errored-turn exit (#18) is deferred until after the sync", () => {
  const src = readFileSync(QUEUE_MTS, "utf8");
  const guardAt = src.indexOf("async function finalTurnError(");
  const turnErrAt = src.indexOf("if (turnError) {");
  const syncAt = src.indexOf("await endOfRunSync({ repoRoot: root, deleteOnSuccess: false, onLanded, out: errOut });", turnErrAt);
  assert.ok(guardAt > -1 && turnErrAt > -1 && syncAt > -1, "the #18 detection, the errored-turn branch and its sync must all exist");
  assert.ok(turnErrAt < syncAt, "the sync must run in every resolve path — an errored turn must not skip it (its commits may still have landed)");
  assert.doesNotMatch(src, /stopReason === "error"\)\s*\{\s*\n\s*console\.error[^\n]+\n\s*process\.exit/, "the guard must not exit inside the detection loop anymore");
});

test("main.mts wiring: the launch guard (#189) still runs before the queue loop", () => {
  const src = readFileSync(MAIN_MTS, "utf8");
  const guardAt = src.indexOf("await startupGuard(");
  const runAt = src.indexOf("const queueResult = await runQueue({");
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
