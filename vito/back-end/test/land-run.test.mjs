import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { landRun } from "../src/land-run.mjs";

const sh = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" }).trim();

function repo() {
  const root = mkdtempSync(join(tmpdir(), "land-run-"));
  sh(root, "init", "-q", "-b", "main");
  writeFileSync(join(root, "a.txt"), "base\n");
  sh(root, "add", "."); sh(root, "commit", "-qm", "base");
  return root;
}

function branch(root, name, file, text) {
  sh(root, "checkout", "-qb", name);
  writeFileSync(join(root, file), text);
  sh(root, "add", "."); sh(root, "commit", "-qm", name);
  const sha = sh(root, "rev-parse", "HEAD");
  sh(root, "checkout", "-q", "main");
  return sha;
}

const ctx = (root) => ({ config: { repoRoot: root, runsDir: join(root, "runs"), landGate: ["true"] } });

test("land-run: a missing branch is refused with 409", async () => {
  const root = repo();
  await assert.rejects(landRun(ctx(root), { id: "r1", branch: "nope" }, "abc"), { status: 409 });
});

test("land-run: a conflicting merge is refused with 409", async () => {
  const root = repo();
  const sha = branch(root, "b", "a.txt", "theirs\n");
  writeFileSync(join(root, "a.txt"), "ours\n");
  sh(root, "commit", "-qam", "ours");
  await assert.rejects(landRun(ctx(root), { id: "r2", branch: "b" }, sha), /merge with main refused/);
});

test("land-run: a root that cannot fast-forward is refused", async () => {
  const root = repo();
  const sha = branch(root, "c", "new.txt", "x\n");
  writeFileSync(join(root, "new.txt"), "untracked\n");
  await assert.rejects(landRun(ctx(root), { id: "r3", branch: "c" }, sha), /main refused the landing/);
});

test("land-run: a clean branch lands", async () => {
  const root = repo();
  const sha = branch(root, "d", "d.txt", "x\n");
  const out = await landRun(ctx(root), { id: "r4", branch: "d" }, sha);
  assert.equal(sh(root, "rev-parse", "main"), out.landed);
});
