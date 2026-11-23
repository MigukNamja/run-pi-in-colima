/**
 * Seam: scanners/src/ccnscan.py --soft (#834) — the warn-only soft limit for new
 * files: 200 lines per file, 50 per function, base ref resolved without a
 * network, exit 0 whatever it finds.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const SCAN = resolve(import.meta.dirname, "..", "..", "src", "ccnscan.py");

function git(cwd, ...argv) {
  const r = spawnSync("git", argv, { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${argv.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "ccnscan-soft-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "t");
  git(dir, "config", "commit.gpgsign", "false");
  return dir;
}

const put = (dir, rel, text) => {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), text);
};
const lines = (n, prefix = "const v") => Array.from({ length: n }, (_, i) => `${prefix}${i} = ${i};`).join("\n") + "\n";
const commit = (dir, msg) => {
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", msg);
};
const fn = (n) => `function big() {\n${Array.from({ length: n - 2 }, (_, i) => `  void ${i};`).join("\n")}\n}\n`;

function scan(dir, ...extra) {
  const env = { ...process.env };
  delete env.VERIFY_BASE;
  const r = spawnSync("python3", [SCAN, dir, "--soft", ...extra], { encoding: "utf8", env: { ...env, ...(extra.env ?? {}) } });
  return { status: r.status, out: r.stdout, err: r.stderr };
}

function withBranch(setup, change, ...extra) {
  const dir = repo();
  try {
    setup(dir);
    commit(dir, "base");
    git(dir, "checkout", "-q", "-b", "work");
    change(dir);
    return scan(dir, "--base", "main", ...extra);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const base = (dir) => put(dir, "keep.txt", "x\n");

test("a new 201-line file warns once with exit 0; 200 lines does not", () => {
  const r = withBranch(base, (d) => { put(d, "a.mjs", lines(201)); put(d, "b.mjs", lines(200)); commit(d, "new"); });
  assert.equal(r.status, 0);
  assert.match(r.out, /^soft-limit a\.mjs lines=201 soft=200$/m);
  assert.doesNotMatch(r.out, /b\.mjs/);
  assert.match(r.out, /^soft-limit: 1 unacknowledged, 0 acknowledged$/m);
});

test("a function in a new file warns at 51 lines, not at 50", () => {
  const r = withBranch(base, (d) => { put(d, "f51.mjs", fn(51)); put(d, "f50.mjs", fn(50)); commit(d, "new"); });
  assert.match(r.out, /^soft-limit f51\.mjs:1 big lines=51 soft=50$/m);
  assert.doesNotMatch(r.out, /f50/);
});

test("an existing 250-line file edited by +40 lines, or to 299 lines, gets no warning", () => {
  const r = withBranch(
    (d) => { base(d); put(d, "old.mjs", lines(250)); put(d, "o2.mjs", lines(100)); },
    (d) => { put(d, "old.mjs", lines(290)); put(d, "o2.mjs", lines(299)); commit(d, "edit"); },
  );
  assert.equal(r.out, "");
});

test("a pure rename warns nothing; a split file does", () => {
  const r = withBranch(
    (d) => { base(d); put(d, "big.mjs", lines(250)); put(d, "src.mjs", lines(420)); },
    (d) => {
      git(d, "mv", "big.mjs", "moved.mjs");
      mkdirSync(join(d, "pre"));
      git(d, "mv", "moved.mjs", "pre/moved.mjs");
      put(d, "src.mjs", lines(210));
      put(d, "split.mjs", lines(210, "const w"));
      commit(d, "split");
    },
  );
  assert.doesNotMatch(r.out, /moved/);
  assert.match(r.out, /^soft-limit split\.mjs lines=210 soft=200$/m);
});

test("a new 250-line json, a gitignored file and excluded dirs produce nothing", () => {
  const r = withBranch(base, (d) => {
    put(d, ".gitignore", "docs/research/\n");
    put(d, "data.json", lines(250, "  \"k\": "));
    put(d, "docs/research/x.mjs", lines(250));
    put(d, "harness/fixtures/y.mjs", lines(250));
    commit(d, "new");
    put(d, "docs/research/z.mjs", lines(250));
  });
  assert.equal(r.out, "");
});

test("an untracked new 201-line file warns", () => {
  const r = withBranch(base, (d) => put(d, "u.mjs", lines(201)));
  assert.match(r.out, /^soft-limit u\.mjs lines=201 soft=200$/m);
  assert.equal(r.status, 0);
});

test("no resolvable base prints the skipped line and exits 0", () => {
  const dir = repo();
  try {
    put(dir, "a.mjs", lines(201));
    commit(dir, "only");
    git(dir, "branch", "-m", "trunk");
    const r = scan(dir);
    assert.equal(r.status, 0);
    assert.equal(r.out.trim(), "soft limit: skipped (no base ref)");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("$VERIFY_BASE with no origin remote yields real warnings", () => {
  const dir = repo();
  try {
    base(dir);
    commit(dir, "base");
    git(dir, "checkout", "-q", "-b", "work");
    put(dir, "a.mjs", lines(201));
    commit(dir, "new");
    const r = spawnSync("python3", [SCAN, dir, "--soft"], { encoding: "utf8", env: { ...process.env, VERIFY_BASE: "main" } });
    assert.equal(r.status, 0);
    assert.match(r.stdout, /soft-limit a\.mjs lines=201/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("main equal to HEAD prints the base-is-HEAD line and still judges untracked files", () => {
  const dir = repo();
  try {
    base(dir);
    commit(dir, "base");
    put(dir, "u.mjs", lines(201));
    const r = scan(dir);
    assert.equal(r.status, 0);
    assert.match(r.out, /^soft limit: base is HEAD, only uncommitted files judged$/m);
    assert.match(r.out, /^soft-limit u\.mjs lines=201 soft=200$/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--soft exits 0 beside --fail, and a separate hard scan still exits non-zero", () => {
  const dir = repo();
  try {
    base(dir);
    commit(dir, "base");
    git(dir, "checkout", "-q", "-b", "work");
    put(dir, "huge.mjs", lines(301));
    commit(dir, "new");
    const soft = spawnSync("python3", [SCAN, dir, "--soft", "--base", "main", "--fail", "--files"], { encoding: "utf8" });
    assert.equal(soft.status, 0);
    put(dir, ".filelength-baseline.json", '{"total": 0}\n');
    const hard = spawnSync("python3", [SCAN, dir, "--files", "--fail"], { encoding: "utf8" });
    assert.equal(hard.status, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--json carries the count and the warnings", () => {
  const r = withBranch(base, (d) => { put(d, "a.mjs", lines(201)); commit(d, "new"); }, "--json");
  const data = JSON.parse(r.out);
  assert.equal(data.count, 1);
  assert.equal(data.warnings[0].path, "a.mjs");
});
