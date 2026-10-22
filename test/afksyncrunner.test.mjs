// #188 — the runner's end-of-run sync (.sandcastle/afksync.mjs), tmp-clone
// based the afklive/afklock way.
//
// main.mts owns the sync merge now: branchStrategy is { type: "branch",
// branch: "afk/staging" } (sandcastle never touches the host tree), and
// after run() resolves the runner re-runs the shared preflight, merges
// --ff-only with stderr captured, and deletes the staging branch only after
// the merge has landed (#162's ordering). A rejected run() reconciles from
// the staging branch against the launcher's pinned base (#181's
// AFKREPORT_BASE, exported by bin/afk.sh) and NEVER deletes the branch.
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

function runSync(h, opts = {}) {
  const c = collector();
  const r = endOfRunSync({ repoRoot: h.dir, out: c.stream, ...opts });
  return { r, stderr: c.text() };
}

// --- the merge itself -----------------------------------------------------------

test("ff-only happy path: the staging branch lands on main and is deleted, only after the merge", () => {
  const h = fixture();
  try {
    const base = h.rev("main");
    const tip = h.commitOn();
    assert.notEqual(tip, base);
    const { r, stderr } = runSync(h);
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

test("already up to date: a staging branch at main syncs as a no-op and is deleted", () => {
  const h = fixture();
  try {
    const base = h.rev("main");
    h.git(["branch", BRANCH, base]); // exists, holds nothing new
    const { r } = runSync(h);
    assert.equal(r.outcome, "synced");
    assert.equal(r.commits, 0);
    assert.equal(r.deleted, true, "'Already up to date' is a successful merge — the branch dies after it");
    assert.equal(h.rev(BRANCH), null);
  } finally {
    h.cleanup();
  }
});

test("no staging branch: nothing to sync, nothing deleted, no guide", () => {
  const h = fixture();
  try {
    const { r, stderr } = runSync(h);
    assert.equal(r.outcome, "nothing-to-sync");
    assert.equal(r.deleted, false);
    assert.equal(stderr, "", "a silent no-op must not print a refusal guide");
  } finally {
    h.cleanup();
  }
});

// --- the refusal classification matrix ------------------------------------------

test("dirty tree (dirtied during the run): the module's named repair relayed VERBATIM, branch survives", () => {
  const h = fixture();
  try {
    h.commitOn();
    writeFileSync(join(h.dir, "base.txt"), "dirtied during the run\n"); // tracked, uncommitted
    const { r, stderr } = runSync(h);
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

test("mid-merge (MERGE_HEAD left by an interactive session): classified via the shared preflight, branch survives", () => {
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
    const { r, stderr } = runSync(h);
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "preflight");
    assert.match(stderr, /a merge is already in progress/);
    assert.ok(h.rev(BRANCH), "the staging branch must survive every refusal");
  } finally {
    h.cleanup();
  }
});

test("non-ff (main moved during the run): classified from the captured merge stderr, git's real output shown, branch survives", () => {
  const h = fixture();
  try {
    const base = h.rev("main");
    const tip = h.commitOn(); // forked from base
    // main moves during the "run"
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const { r, stderr } = runSync(h);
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

// --- the catch path -------------------------------------------------------------

test("catch-reconcile: a rejected run's commits sync by the same path and the branch is NEVER deleted", () => {
  const h = fixture();
  try {
    const base = h.rev("main"); // == AFKREPORT_BASE the launcher pinned
    const tip = h.commitOn();
    const { r, stderr } = runSync(h, { deleteOnSuccess: false, base });
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
    assert.equal(r.deleted, false, "the catch path must never delete the branch — even on success");
    assert.equal(h.rev("main"), tip, "the commits landed on main");
    assert.equal(h.rev(BRANCH), tip, "the staging branch survives for inspection");
    assert.match(stderr, /staging branch KEPT/);
  } finally {
    h.cleanup();
  }
});

test("catch path with nothing ahead of the pinned base: nothing to reconcile, branch untouched", () => {
  const h = fixture();
  try {
    const base = h.rev("main");
    h.git(["branch", BRANCH, base]); // exists, but base..branch is empty
    const { r } = runSync(h, { deleteOnSuccess: false, base });
    assert.equal(r.outcome, "nothing-to-sync", "the run rejected before committing — nothing to reconcile");
    assert.ok(h.rev(BRANCH), "the branch survives");
  } finally {
    h.cleanup();
  }
});

test("catch path with no branch at all (run rejected before any commit): nothing to reconcile", () => {
  const h = fixture();
  try {
    const { r } = runSync(h, { deleteOnSuccess: false, base: h.rev("main") });
    assert.equal(r.outcome, "nothing-to-sync");
  } finally {
    h.cleanup();
  }
});

test("catch path without a pinned base (direct main.mts invocation): falls back to HEAD", () => {
  const h = fixture();
  try {
    const tip = h.commitOn();
    const { r } = runSync(h, { deleteOnSuccess: false, base: "" });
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

test("main.mts wiring: branch strategy is the staging branch, merge-to-head is gone, the sync is ours", () => {
  const src = readFileSync(MAIN_MTS, "utf8");
  assert.match(src, /branchStrategy: \{ type: "branch", branch: STAGING_BRANCH \}/, "sandcastle must commit onto afk/staging in its worktree, never merge-to-head");
  assert.doesNotMatch(src, /merge-to-head/, "the upstream merge-to-head strategy must be gone (#1053's SyncError wall)");
  assert.match(src, /from "\.\/afksync\.mjs"/, "main.mts must import the runner sync module");
  assert.match(src, /endOfRunSync\(\{ repoRoot: resolve\(import\.meta\.dirname, "\.\."\), deleteOnSuccess: true \}\)/, "the resolve-path sync deletes the branch after the merge");
  assert.match(src, /endOfRunSync\(\{ repoRoot: resolve\(import\.meta\.dirname, "\.\."\), deleteOnSuccess: false \}\)/, "the catch path reconciles and never deletes");
  assert.match(src, /AFK run rejected/, "run() rejections must be caught and surfaced (upstream #1048)");
});

test("main.mts wiring: the errored-turn exit (#18) is deferred until after the sync", () => {
  const src = readFileSync(MAIN_MTS, "utf8");
  const guardAt = src.indexOf("let erroredTurn = false;");
  const syncAt = src.indexOf("const syncResult = endOfRunSync(");
  const exitAt = src.indexOf("if (erroredTurn) process.exit(1);");
  assert.ok(guardAt > -1 && syncAt > -1 && exitAt > -1, "the #18 flag, the sync and the deferred exit must all exist");
  assert.ok(guardAt < syncAt && syncAt < exitAt, "the sync must run in every resolve path — an errored turn must not skip it (pre-#188 the merge was inside run())");
  assert.doesNotMatch(src, /stopReason === "error"\)\s*\{\s*\n\s*console\.error[^\n]+\n\s*process\.exit/, "the guard must not exit inside the detection loop anymore");
});

test("main.mts wiring: the launch guard (#189) still runs before run()", () => {
  const src = readFileSync(MAIN_MTS, "utf8");
  const guardAt = src.indexOf("await startupGuard(");
  const runAt = src.indexOf("runResult = await run({");
  assert.ok(guardAt > -1 && runAt > -1 && guardAt < runAt, "the #189 guard (shared preflight + single-flight lock) must run BEFORE run()");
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
