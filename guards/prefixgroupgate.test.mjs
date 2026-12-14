import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { cpTree } from "../harness/lib/cptree.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const LIB = join(ROOT, ".github", "scripts", "verifylocallib");
const read = (parts) => readFileSync(join(ROOT, ...parts), "utf8");

function sh(cwd, cmd, args, env = {}) {
  return spawnSync(cmd, args, { cwd, encoding: "utf8", env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("VERIFY_"))), ...env } });
}

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "prefixgate-"));
  mkdirSync(join(dir, ".github", "scripts"), { recursive: true });
  cpTree(LIB, join(dir, ".github", "scripts", "verifylocallib"), { recursive: true });
  cpTree(join(ROOT, ".github", "scripts", "verify-local.sh"), join(dir, ".github", "scripts", "verify-local.sh"));
  mkdirSync(join(dir, "bin", "lib"), { recursive: true });
  cpTree(join(ROOT, "scanners", "src", "prefixscan.py"), join(dir, "scanners", "src", "prefixscan.py"));
  cpTree(join(ROOT, "scanners", "src", "prefixscanlib"), join(dir, "scanners", "src", "prefixscanlib"), { recursive: true });
  cpTree(join(ROOT, "scanners", "src", "ccnscanlib"), join(dir, "scanners", "src", "ccnscanlib"), { recursive: true, filter: (s) => !s.includes("test") });
  writeFileSync(join(dir, ".prefixgroup-baseline.json"), JSON.stringify({ entries: [] }));
  mkdirSync(join(dir, "svc", "src"), { recursive: true });
  for (let i = 0; i < 4; i++) writeFileSync(join(dir, "svc", "src", `grp-f${i}.mjs`), "");
  for (const [step, args] of [
    ["init", ["init", "-q", "-b", "main"]],
    ["add", ["add", "-A"]],
    ["commit", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "base"]],
  ]) {
    const seeded = sh(dir, "git", args);
    assert.equal(seeded.status, 0, `git ${step} failed to seed the fixture: ${seeded.stderr || seeded.error}`);
  }
  return dir;
}

const verify = (dir) => sh(dir, "bash", [".github/scripts/verify-local.sh", "--only", "prefixgroup"], { VERIFY_BASE: "main" });

test("#843: prefixgroup is a listed verify-local step, wired to the read-only check and never to --fix", () => {
  const list = sh(ROOT, "bash", [".github/scripts/verify-local.sh", "--list"]).stdout.split("\n");
  assert.ok(list.includes("prefixgroup"), "--list names the step");
  const step = read([".github", "scripts", "verifylocallib", "prefixgroup.sh"]);
  assert.match(step, /python3 scanners\/src\/prefixscan\.py --check \./);
  assert.doesNotMatch(step, /--fix|--rebaseline/, "the step never mutates the tree");
  assert.doesNotMatch(read([".github", "scripts", "verify-local.sh"]), /prefixscan\.py/, "the executor lives only in the step file");
});

test("#843: the gate row exists and the push gate does not carry the step", () => {
  assert.match(read(["docs", "architecture", "gates.md"]), /^\| `prefixgroup` \|/m);
  assert.doesNotMatch(read(["package.json"]), /--only prefixgroup/);
});

test("#843: a 5th same-prefix file fails with the move line and fix command, and passes once grouped", () => {
  const dir = repo();
  try {
    const c = verify(dir);
    assert.equal(c.status, 0, c.stdout + c.stderr);
    writeFileSync(join(dir, "svc", "src", "grp-f4.mjs"), "");
    sh(dir, "git", ["add", "-A"]);
    const r = verify(dir);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stdout, /would move 5 files with prefix grp to directory grp \(in svc\/src\)/);
    assert.match(r.stdout, /fix: mkdir -p svc\/src\/grp && git mv /);
    const fix = r.stdout.match(/fix: (.*)/)[1];
    assert.equal(sh(dir, "bash", ["-c", fix]).status, 0);
    assert.equal(verify(dir).status, 0, "grouped files pass");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const defaultRun = (dir) => sh(dir, "bash", ["-c", "source .github/scripts/verifylocallib/prefixgroup.sh; ALL=0; ONLY=(); BASE=main; HEAD_REF=HEAD; LOG=$(mktemp); step_prefixgroup"]);

function branch(dir, files) {
  const cut = sh(dir, "git", ["checkout", "-qB", "work"]);
  assert.equal(cut.status, 0, `git checkout failed: ${cut.stderr || cut.error}`);
  for (const f of files) {
    mkdirSync(join(dir, f, ".."), { recursive: true });
    writeFileSync(join(dir, f), "");
  }
  const staged = sh(dir, "git", ["add", "-A"]);
  assert.equal(staged.status, 0, `git add failed: ${staged.stderr || staged.error}`);
  const recorded = sh(dir, "git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "work"]);
  assert.equal(recorded.status, 0, `git commit failed: ${recorded.stderr || recorded.error}`);
}

test("#843: the default run judges only the folders the diff touches", () => {
  const dir = repo();
  try {
    writeFileSync(join(dir, "svc", "src", "grp-f4.mjs"), "");
    sh(dir, "git", ["add", "-A"]);
    sh(dir, "git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "debt"]);
    branch(dir, ["README.md"]);
    assert.match(defaultRun(dir).stdout, /nothing to group/);
    branch(dir, ["other/src/a.mjs"]);
    const elsewhere = defaultRun(dir);
    assert.equal(elsewhere.status, 0, elsewhere.stdout);
    assert.match(elsewhere.stdout, /no violation in a folder this diff touches/);
    branch(dir, ["svc/src/grp-f5.mjs"]);
    const here = defaultRun(dir);
    assert.equal(here.status, 1, here.stdout);
    assert.match(here.stdout, /fix: mkdir -p svc\/src\/grp/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
