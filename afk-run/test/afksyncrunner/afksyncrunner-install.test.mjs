import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ROOT, BRANCH, fixture, runSync, syncedSuiteGate } from "./afksyncrunner-kit.mjs";
import { requiresFixture } from "./afksyncrunner-kit2.mjs";
import { cpTree } from "../../../harness/lib/cptree.mjs";

test("#573 the whole-tree gate's install phase provisions every declared requires path through the mirror's deps step, each hint once, in manifest order", async () => {
  const marksDir = mkdtempSync(join(tmpdir(), "afkmarks-"));
  const marks = join(marksDir, "hints.txt");
  const h = requiresFixture([
    [
      { path: "tool-one/node_modules", hint: `mkdir -p tool-one/node_modules && printf 'one\\n' >> ${marks}` },
      { path: "tool-two/node_modules", hint: `mkdir -p tool-two/node_modules && printf 'two\\n' >> ${marks}` },
    ],
    [{ path: "tool-two-again/node_modules", hint: `mkdir -p tool-two/node_modules && printf 'two\\n' >> ${marks}` }],
  ]);
  try {
    h.commitOn();
    const gate = { ...syncedSuiteGate, cacheDeps: true };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
    assert.deepEqual(readFileSync(marks, "utf8").trim().split("\n"), ["one", "two"], "the duplicated hint ran once — a landing installs each declared dependency exactly once, via the one deps step");
  } finally {
    h.cleanup();
    rmSync(marksDir, { recursive: true, force: true });
  }
});

test("#573 a declared requires hint that fails refuses the landing as a capability refusal carrying the anchored install line — an unprovisioned tree never lands", async () => {
  const h = requiresFixture([[{ path: "tool/node_modules", hint: "sh -c 'echo the-hint-broke >&2; exit 3'" }]]);
  try {
    const tip = h.rev(BRANCH) ?? h.commitOn();
    const mainBefore = h.rev("main");
    const gate = { ...syncedSuiteGate, cacheDeps: true };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "refused", `stderr: ${stderr}`);
    assert.equal(r.kind, "capability", `stderr: ${stderr}`);
    assert.match(stderr, /the whole-tree gate cannot run on this host — install sh -c 'echo the-hint-broke >&2; exit 3'/);
    assert.match(stderr, /FAIL deps — the step cannot run here: install sh -c 'echo the-hint-broke >&2; exit 3'/, "the anchored line #570's routing parses");
    assert.match(stderr, /the-hint-broke/, "the hint's own output is the evidence");
    assert.match(stderr, /fail closed|nothing lands|installing it and re-running/);
    assert.equal(h.rev("main"), mainBefore, "nothing landed");
    assert.equal(h.rev(BRANCH), tip, "the staging branch survives the refusal");
  } finally {
    h.cleanup();
  }
});

test("#586 the reconcile merge refused before it starts by an untracked collision: kind merge, the collision repair, git's real output", async () => {
  const h = fixture();
  try {
    const tip = h.commitOn("collide.txt");
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const mainBefore = h.rev("main");
    const gate = { ...syncedSuiteGate, testArgv: ["sh", "-c", `printf 'untracked\\n' > ${JSON.stringify(join(h.dir, "collide.txt"))}`] };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "refused", `stderr: ${stderr}`);
    assert.equal(r.kind, "merge", `stderr: ${stderr}`);
    assert.match(stderr, /the reconcile merge refused before it started \(an untracked file would be overwritten, or a git lock is held\)/);
    assert.match(stderr, /nothing was merged and the tree is unchanged/);
    assert.match(stderr, /Clear the named collision or lock, then re-run the launcher/);
    assert.match(stderr, /untracked working tree files would be overwritten/, "git's real output reaches the guide, not a swallow");
    assert.match(r.detail, /untracked working tree files would be overwritten/);
    assert.equal(h.rev("main"), mainBefore, "main is untouched — the merge never started");
    assert.notEqual(h.rev(BRANCH), tip, "the gated rebase moved the branch before the merge refused — the rebased tip survives for inspection");
    assert.equal(h.rev(`${h.rev(BRANCH)}^`), mainBefore, "the surviving branch points at the rebased tip — built on main's frozen tip");
    assert.notEqual(h.git(["rev-parse", "-q", "--verify", "MERGE_HEAD"]).status, 0, "no merge is left in progress");
  } finally {
    h.cleanup();
  }
});

test("#586 the reconcile merge refused before it starts by a dirty tracked file: kind merge, the collision repair, git's real output", async () => {
  const h = fixture();
  try {
    const tip = h.commitOn("base.txt");
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const mainBefore = h.rev("main");
    const gate = { ...syncedSuiteGate, testArgv: ["sh", "-c", `printf 'dirt\\n' >> ${JSON.stringify(join(h.dir, "base.txt"))}`] };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "refused", `stderr: ${stderr}`);
    assert.equal(r.kind, "merge", `stderr: ${stderr}`);
    assert.match(stderr, /the reconcile merge refused before it started \(an untracked file would be overwritten, or a git lock is held\)/);
    assert.match(stderr, /nothing was merged and the tree is unchanged/);
    assert.match(stderr, /Your local changes to the following files would be overwritten/, "git's real output reaches the guide, not a swallow");
    assert.match(r.detail, /Your local changes to the following files would be overwritten/);
    assert.equal(h.rev("main"), mainBefore, "main is untouched — the merge never started");
    assert.notEqual(h.rev(BRANCH), tip, "the gated rebase moved the branch before the merge refused — the rebased tip survives for inspection");
    assert.equal(h.rev(`${h.rev(BRANCH)}^`), mainBefore, "the surviving branch points at the rebased tip — built on main's frozen tip");
    assert.notEqual(h.git(["rev-parse", "-q", "--verify", "MERGE_HEAD"]).status, 0, "no merge is left in progress");
  } finally {
    h.cleanup();
  }
});

test("#586 a held index.lock refuses the reconcile merge, git's real output naming the lock — which arm it lands in is git's business", async () => {
  const h = fixture();
  mkdirSync(join(h.dir, ".github", "scripts"), { recursive: true });
  copyFileSync(resolve(ROOT, ".github", "scripts", "verify-local.sh"), join(h.dir, ".github", "scripts", "verify-local.sh"));
  cpTree(resolve(ROOT, ".github", "scripts", "verifylocallib"), join(h.dir, ".github", "scripts", "verifylocallib"), { recursive: true });
  h.git(["add", ".github/scripts/verify-local.sh", ".github/scripts/verifylocallib"]);
  h.git(["commit", "-q", "-m", "ship the mirror"]);
  try {
    const tip = h.commitOn();
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const mainBefore = h.rev("main");
    const gate = { ...syncedSuiteGate, testArgv: ["sh", "-c", `printf '' > ${JSON.stringify(join(h.dir, ".git", "index.lock"))}`] };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "refused", `stderr: ${stderr}`);
    assert.ok(["merge", "hook"].includes(r.kind), `a held lock is never a pass: kind ${r.kind}\n${stderr}`);
    assert.match(r.detail, /index\.lock|Unable to write index/, "git names the held lock, and that name is the detail the caller gets");
    assert.match(stderr, /the reconcile merge (was )?refused/);
    if (r.kind === "hook") {
      assert.match(stderr, /WARNING: MERGE_HEAD survived the abort/, "a merge that started is reported as started, with the by-hand warning");
    }
    assert.equal(h.rev("main"), mainBefore, "nothing landed");
    assert.notEqual(h.rev(BRANCH), tip, "the branch -f is not blocked by the held lock — the rebased tip survives for inspection");
    assert.equal(h.rev(`${h.rev(BRANCH)}^`), mainBefore, "the surviving branch points at the rebased tip — built on main's frozen tip");
  } finally {
    h.cleanup();
  }
});
