import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkCapability, probeMergedTree } from "../../src/afksync/afksync-mergedtree.mjs";
import { nonRepoDir } from "../../../harness/lib/nonrepodir.mjs";

const run = (cwd, argv) => execFileSync("git", argv, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function repo() {
  const root = mkdtempSync(join(tmpdir(), "mtprobe-"));
  run(root, ["init", "-q", "-b", "main"]);
  run(root, ["config", "user.email", "t@example.com"]);
  run(root, ["config", "user.name", "t"]);
  writeFileSync(join(root, "f.txt"), "base\n");
  run(root, ["add", "."]);
  run(root, ["commit", "-q", "-m", "base"]);
  return root;
}

function side(root, branch, file, text) {
  run(root, ["checkout", "-q", "-b", branch, "main"]);
  writeFileSync(join(root, file), text);
  run(root, ["add", "."]);
  run(root, ["commit", "-q", "-m", branch]);
  run(root, ["checkout", "-q", "main"]);
}

test("checkCapability refuses an old git with kind capability", () => {
  const r = checkCapability({ root: ".", gate: { gitVersion: "git version 2.30.0" } });
  assert.equal(r.kind, "capability");
  assert.equal(r.mergeErr, null);
  assert.match(r.repair, /needs git 2\.38\+/);
  assert.match(r.repair, /2\.30\.0/);
  assert.match(r.detail, /git too old/);
});

test("checkCapability refuses an unparseable version", () => {
  const r = checkCapability({ root: ".", gate: { gitVersion: "" } });
  assert.equal(r.kind, "capability");
  assert.match(r.repair, /an unparseable git/);
});

test("checkCapability passes a new git, and the real host git", () => {
  assert.equal(checkCapability({ root: ".", gate: { gitVersion: "git version 2.45.1" } }), null);
  assert.equal(checkCapability({ root: ".", gate: {} }), null);
});

test("probeMergedTree returns the tree id of a clean merge", () => {
  const root = repo();
  side(root, "feat", "g.txt", "g\n");
  const out = probeMergedTree({ root, branch: "feat", hostBranch: "main" });
  assert.equal(out.refusal, null);
  assert.match(out.tree, /^[0-9a-f]{40,64}$/);
});

test("probeMergedTree refuses a conflict as non-ff", () => {
  const root = repo();
  side(root, "feat", "f.txt", "feat\n");
  writeFileSync(join(root, "f.txt"), "main\n");
  run(root, ["commit", "-q", "-am", "main change"]);
  const out = probeMergedTree({ root, branch: "feat", hostBranch: "main" });
  assert.equal(out.tree, null);
  assert.equal(out.refusal.kind, "non-ff");
  assert.ok(out.refusal.repair.length > 0);
  assert.ok(out.refusal.mergeErr.length > 0);
});

test("probeMergedTree fails closed with plumbing on any other git failure", () => {
  const root = nonRepoDir("mtplumb-");
  const out = probeMergedTree({ root, branch: "feat", hostBranch: "main" });
  assert.equal(out.tree, null);
  assert.equal(out.refusal.kind, "plumbing");
  assert.match(out.refusal.repair, /fail closed/);
  assert.ok(out.refusal.detail.length > 0);
});
