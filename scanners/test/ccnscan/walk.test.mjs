import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { REPO, writeTree } from "./helpers.mjs";

const SRC = resolve(dirname(resolve(import.meta.dirname, "../../src/ccnscanlib/walk.py")), "..");

function py(expr, args = []) {
  const code = `import json, sys\nfrom pathlib import Path\nfrom ccnscanlib import walk\nargs = sys.argv[1:]\nr = ${expr}\nprint(json.dumps(sorted(r) if isinstance(r, (set, frozenset)) else r))`;
  const r = spawnSync("python3", ["-c", code, ...args], { encoding: "utf8", env: { ...process.env, PYTHONPATH: SRC } });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

const plain = (files) => {
  const root = mkdtempSync(join(tmpdir(), "walk-plain-"));
  writeTree(root, files);
  return root;
};

const gitRepo = (files, ignore = "") => {
  const root = plain(files);
  if (ignore) writeFileSync(join(root, ".gitignore"), ignore);
  assert.equal(spawnSync("git", ["init", "-q"], { cwd: root }).status, 0);
  return root;
};

const skipEntry = (rel, name) => py("walk.skip_entry(args[0], args[1])", [rel, name]);

test("skip_entry: every SKIP_DIR_NAMES name is skipped at any depth", () => {
  const names = py("walk.SKIP_DIR_NAMES");
  for (const name of [".ai", ".sandcastle", "node_modules", "tmp", ".repowise", ".git", "coverage", ".scratch", "dist", ".venv", "__pycache__", ".repowise-workspace"])
    assert.ok(names.includes(name), `${name} is on the skip list`);
  for (const name of names) {
    assert.equal(skipEntry("", name), true, `${name} at the root`);
    assert.equal(skipEntry(".", name), true, `${name} at the dot root`);
    assert.equal(skipEntry("a/b/c", name), true, `${name} deep`);
  }
  assert.equal(skipEntry("a", "src"), false);
});

test("skip_entry: harness/fixtures and beneath are skipped by prefix, harness/fixtures-x is not", () => {
  assert.equal(skipEntry("harness", "fixtures"), true);
  assert.equal(skipEntry("harness/fixtures", "ccnscan"), true);
  assert.equal(skipEntry("harness/fixtures/ccnscan/deep", "x"), true);
  assert.equal(skipEntry("harness", "fixtures-x"), false);
  assert.equal(skipEntry("harness", "lib"), false);
  assert.equal(skipEntry("other", "fixtures"), false);
});

test("tracked_dirs: None outside a git tree", () => {
  assert.equal(py("walk.tracked_dirs(Path(args[0]))", plain({ "a/x.mjs": "" })), null);
});

test("tracked_dirs: None when the git root is not the scan root", () => {
  const root = gitRepo({ "sub/x.mjs": "" });
  assert.equal(py("walk.tracked_dirs(Path(args[0]))", join(root, "sub")), null);
});

test("tracked_dirs: the directory closure of tracked and unignored files, minus gitignored directories", () => {
  const root = gitRepo({ "a/b/c/x.mjs": "", "src/y.mjs": "", "othertool/z.mjs": "", "top.mjs": "" }, "othertool/\n");
  spawnSync("git", ["add", "src"], { cwd: root });
  assert.deepEqual(py("walk.tracked_dirs(Path(args[0]))", [root]), ["", "a", "a/b", "a/b/c", "src"]);
});

test("tracked_dirs: a tracked file keeps its directories even when no other file is there", () => {
  const root = gitRepo({ "only/deep/x.mjs": "" });
  assert.deepEqual(py("walk.tracked_dirs(Path(args[0]))", [root]), ["", "only", "only/deep"]);
});

test("git_toplevel_is: true at the repo root, false below it and outside it", () => {
  const root = gitRepo({ "sub/x.mjs": "" });
  assert.equal(py("walk.git_toplevel_is(Path(args[0]))", [root]), true);
  assert.equal(py("walk.git_toplevel_is(Path(args[0]))", join(root, "sub")), false);
  assert.equal(py("walk.git_toplevel_is(Path(args[0]))", plain({ "a.mjs": "" })), false);
});

test("walk_skip: in a git tree a directory with no listed file is skipped", () => {
  const root = gitRepo({ "kept/x.mjs": "", "ignored/y.mjs": "" }, "ignored/\n");
  mkdirSync(join(root, "empty"));
  const skip = (rel, name) => py("walk.walk_skip(Path(args[0]))(args[1], args[2])", [root, rel, name]);
  assert.equal(skip("", "ignored"), true);
  assert.equal(skip("", "empty"), true);
  assert.equal(skip("", "kept"), false);
  assert.equal(skip("", "node_modules"), true);
});

test("walk_skip: in a plain directory the skip list alone applies", () => {
  const root = plain({ "anything/x.mjs": "" });
  const skip = (rel, name) => py("walk.walk_skip(Path(args[0]))(args[1], args[2])", [root, rel, name]);
  assert.equal(skip("", "anything"), false);
  assert.equal(skip("", "node_modules"), true);
  assert.equal(skip("harness", "fixtures"), true);
});

test("source_files: deterministic sorted order, skip list honoured in a plain directory", () => {
  const root = plain({
    "b/z.mjs": "",
    "a/y.sh": "",
    "a/x.py": "",
    "m.cjs": "",
    "node_modules/n.mjs": "",
    "harness/fixtures/f.mjs": "",
    "harness/fixtures-x/g.mjs": "",
    "a/readme.md": "",
  });
  const files = py("walk.source_files(Path(args[0]))", [root]);
  assert.deepEqual(files, ["m.cjs", "a/x.py", "a/y.sh", "b/z.mjs", "harness/fixtures-x/g.mjs"]);
});

test("source_files: in a git tree an unlisted directory is not walked", () => {
  const root = gitRepo({ "keep/k.mjs": "", "off/o.mjs": "" }, "off/\n");
  assert.deepEqual(py("walk.source_files(Path(args[0]))", [root]), ["keep/k.mjs"]);
});

test("is_source: the seven source suffixes are sources, others not", () => {
  for (const name of ["a.mjs", "a.cjs", "a.js", "a.ts", "a.mts", "a.sh", "a.py"]) assert.equal(py("walk.is_source(args[0])", [name]), true, name);
  for (const name of ["a.md", "a.json", "a.txt", "mjs", "a.mjs.bak", "a.tsx"]) assert.equal(py("walk.is_source(args[0])", [name]), false, name);
});

test("dir_sources: sorted, filtered, no ./ prefix at the root", () => {
  assert.deepEqual(py("walk.dir_sources('.', ['b.mjs', 'a.py', 'c.md'])"), ["a.py", "b.mjs"]);
  assert.deepEqual(py("walk.dir_sources('x/y', ['b.sh', 'a.ts', 'c.md'])"), ["x/y/a.ts", "x/y/b.sh"]);
});

test("census: returns (functions, files), functions sorted by (-ccn, -lines, path, line)", () => {
  const branchy = (n) => `export function ${n}(a) {\n  if (a) { return 1; }\n  if (a > 1) { return 2; }\n  return 0;\n}\n`;
  const root = plain({
    "z.mjs": branchy("zz"),
    "a.mjs": `export function aa(a) {\n  if (a) { return 1; }\n  if (a > 1) { return 2; }\n  return 0;\n}\nexport function bb() {\n  return 1;\n}\n`,
    "m.mjs": "export function mm(a) {\n  if (a) {\n    if (a > 1) {\n      return 2;\n    }\n  }\n  if (a > 3) { return 3; }\n  return 0;\n}\n",
  });
  const [functions, files] = py("[walk.census(Path(args[0]))[0], walk.census(Path(args[0]))[1]]", [root]);
  assert.deepEqual(files, ["a.mjs", "m.mjs", "z.mjs"]);
  const keys = functions.map((f) => [-f.ccn, -f.lines, f.path, f.line]);
  const sorted = [...keys].sort((p, q) => {
    for (let i = 0; i < 4; i++) if (p[i] !== q[i]) return p[i] < q[i] ? -1 : 1;
    return 0;
  });
  assert.deepEqual(keys, sorted);
  assert.deepEqual(functions.map((f) => f.name), ["mm", "aa", "zz", "bb"]);
});
