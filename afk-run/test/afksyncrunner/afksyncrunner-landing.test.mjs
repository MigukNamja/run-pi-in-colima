import { test, describe, before, after, it } from "node:test";
import assert from "node:assert/strict";
import { runCaptured } from "../../../harness/lib/runcaptured.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defaultShapeGate } from "../../src/afksync.mjs";
import { AFKSYNC_SH, BRANCH, makeAfksyncrunnerFixture, runSync, greenGate } from "./afksyncrunner-kit.mjs";

test("the rebase path announces the wait before it starts: one console-visible line names the branch, the host branch and the bound", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    h.commitOn();
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const gate = { gitVersion: "git version 2.39.5", installArgv: [], testArgv: ["true"], timeoutSecs: 7 };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
    const line = stderr.split("\n").find((l) => l.includes("testing the rebased tree"));
    assert.ok(line, `the wait is announced before the silent gate:\n${stderr}`);
    assert.match(line, /^==> The AFK run/, "the console filter admits only `==> The AFK run` lines — an unprefixed line is invisible on the terminal");
    assert.match(stderr, /afk\/staging rebases onto main's tip/);
    assert.match(stderr, /one gated attempt/, "the line names the one-attempt rule itself");
    assert.match(stderr, /up to 7s each/, "the bound is the gate's own timeoutSecs, never an invented number");
    assert.ok(stderr.indexOf(line) < stderr.indexOf("landed by fast-forward"), "the announcement precedes the verdict, not the other way round");
  } finally {
    h.cleanup();
  }
});

test("already up to date: a staging branch at main syncs as a no-op and is deleted", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    const base = h.rev("main");
    h.git(["branch", BRANCH, base]);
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
  const h = makeAfksyncrunnerFixture();
  try {
    const { r, stderr } = await runSync(h);
    assert.equal(r.outcome, "nothing-to-sync");
    assert.equal(r.deleted, false);
    assert.equal(stderr, "", "a silent no-op must not print a refusal guide");
  } finally {
    h.cleanup();
  }
});

describe("dirty tree (dirtied during the run): the module's named repair relayed VERBATIM, branch survives", () => {
  let h, ran, direct;
  before(async () => {
    h = makeAfksyncrunnerFixture();
    h.commitOn();
    writeFileSync(join(h.dir, "base.txt"), "dirtied during the run\n");
    ran = await runSync(h);
    direct = await runCaptured("bash", [AFKSYNC_SH, "--preflight"], { cwd: h.dir });
  });
  after(() => h?.cleanup());

  it("refuses as a preflight refusal and keeps the branch", () => {
    assert.equal(ran.r.outcome, "refused");
    assert.equal(ran.r.kind, "preflight");
    assert.equal(ran.r.deleted, false);
    assert.ok(h.rev(BRANCH), "the staging branch must survive every refusal");
  });

  it("relays the module's named repair verbatim", () => {
    assert.equal(direct.status, 1, `the preflight must refuse with exit 1; it reported status ${String(direct.status)}${direct.signal === null ? "" : `, killed by ${direct.signal}`}`);
    assert.ok(ran.stderr.includes(direct.stderr.trim()), `the relay must carry the module's named repair verbatim\nguide:\n${ran.stderr}\nmodule:\n${direct.stderr}`);
    assert.match(ran.stderr, /uncommitted changes in this clone/);
    assert.match(ran.stderr, /commits are safe on staging/);
    assert.match(ran.stderr, /git merge --ff-only afk\/staging/);
    assert.match(ran.stderr, /git branch -d afk\/staging/);
    assert.match(ran.stderr, /never stashes, resets, or aborts on its own/);
  });
});

test("mid-merge (MERGE_HEAD left by an interactive session): classified via the shared preflight, branch survives", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    h.commitOn();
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

test("the default shape gate is the local mirror's health step, strict, over the merge-base with VERIFY_HEAD pinned to the staging branch", async () => {
  assert.deepEqual(defaultShapeGate().argv, ["bash", ".github/scripts/verify-local.sh", "--only", "health", "--strict"]);
  const h = makeAfksyncrunnerFixture();
  try {
    h.commitOn();
    writeFileSync(join(h.dir, "gate-args.txt"), "");
    const mainBefore = h.rev("main");
    const gate = {
      argv: ["sh", "-c", "printf '%s %s' \"$VERIFY_BASE\" \"$VERIFY_HEAD\" > gate-args.txt"],
      timeoutSecs: 5,
    };
    const { r, stderr } = await runSync(h, { shapeGate: gate, suiteGate: greenGate });
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
    const [base, head] = readFileSync(join(h.dir, "gate-args.txt"), "utf8").trim().split(/\s+/);
    assert.equal(head, BRANCH, "VERIFY_HEAD is the staging branch name — the gate judges the branch, not the host HEAD");
    assert.equal(h.rev(head), h.rev(BRANCH), "and in this repo that name resolves to the branch tip");
    assert.equal(base, mainBefore, "VERIFY_BASE is the merge-base of the host branch and the staging branch");
  } finally {
    h.cleanup();
  }
});
