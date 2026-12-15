import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { base, check, committed, files, fix, found, read, run, prefixScanSnapshot } from "./prefixscan-helpers.mjs";

const grouped = (extra = {}) => ({
  ...files("src", "afkq", 5),
  "src/afkq-f0.mjs": 'import { two } from "./afkq-f1.mjs";\nimport { other } from "./other.mjs";\nconsole.log(two + other);\n',
  "src/afkq-f1.mjs": "export const two = 2;\n",
  "src/other.mjs": 'import { two } from "./afkq-f1.mjs";\nexport const other = two + 1;\n',
  ...extra,
});

test("imports are rewritten in both directions, the output is sorted and the files moved are the files the check proposed", () => {
  const root = committed(grouped());
  base(root, []);
  const proposed = found(check(root))[0].files;
  const r = fix(root, "src");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^moved 5 files with prefix afkq to directory afkq$/m);
  assert.equal(r.stdout.trim().split("\n").at(-1), "every UPDATE line must be resolved and --check re-run");
  assert.deepEqual(proposed.map((n) => existsSync(join(root, "src", "afkq", n))), proposed.map(() => true));
  assert.match(read(root, "src/afkq/afkq-f0.mjs"), /from "\.\.\/other\.mjs"/);
  assert.match(read(root, "src/other.mjs"), /from "\.\/afkq\/afkq-f1\.mjs"/);
  assert.equal(run(root, "src/afkq/afkq-f0.mjs").stdout.trim(), "5");
  assert.equal(check(root).status, 0);
});

test("a second --fix moves nothing and the tree is untouched", () => {
  const root = committed(grouped());
  fix(root, "src");
  const before = prefixScanSnapshot(root);
  const again = fix(root, "src");
  assert.equal(again.status, 0);
  assert.doesNotMatch(again.stdout, /moved/);
  assert.equal(prefixScanSnapshot(root), before);
  assert.equal(check(root).status, 0);
});

test("fixture path resolution, JSON path strings and source lines are rewritten", () => {
  const root = committed(grouped({
    "test/afkq.test.mjs": 'import { join } from "node:path";\nexport const p = join(import.meta.dirname, "..", "src", "afkq-f1.mjs");\n',
    "domains.json": '{"files": ["src/afkq-f2.mjs"]}\n',
    "bin/run.sh": 'source ../src/afkq-f3.mjs\n',
  }));
  const r = fix(root, "src");
  assert.equal(r.status, 0, r.stderr);
  assert.match(read(root, "test/afkq.test.mjs"), /"\.\.", "src", "afkq", "afkq-f1\.mjs"/);
  assert.match(read(root, "domains.json"), /src\/afkq\/afkq-f2\.mjs/);
  assert.match(read(root, "bin/run.sh"), /\.\.\/src\/afkq\/afkq-f3\.mjs/);
  assert.doesNotMatch(r.stdout, /^UPDATE/m);
});

test("a reference it cannot resolve prints an UPDATE line and the tree fails until it is resolved", () => {
  const root = committed(grouped({ "src/dyn.mjs": 'const n = "afkq-f1";\nawait import("./" + n + ".mjs");\nexport const via = "./afkq-f1.mjs".length;\nconsole.log(via);\n' }));
  const r = fix(root, "src", ["--json"]);
  const doc = JSON.parse(r.stdout);
  assert.deepEqual(doc.update.map((u) => [u.file, u.line]), [["src/dyn.mjs", 3]]);
  assert.match(doc.update[0].text, /afkq-f1\.mjs/);
  assert.notEqual(run(root, "src/dyn.mjs").status, 0);
  const plain = fix(committed(grouped({ "src/dyn.mjs": 'export const via = "./afkq-f1.mjs";\n' })), "src").stdout.split("\n");
  assert.equal(plain.at(-3), "UPDATE src/dyn.mjs:1: export const via = \"./afkq-f1.mjs\";");
  assert.deepEqual(doc.moved.map((m) => [m.prefix, m.target]), [["afkq", "src/afkq"]]);
});

test("a name clash refuses with exit 2 and moves nothing", () => {
  const root = committed({ ...files("src", "a", 5), "src/a.test.mjs": "" });
  const before = prefixScanSnapshot(root);
  const r = fix(root, "src");
  assert.equal(r.status, 2);
  assert.match(r.stdout, /refused src\/a: name clash/);
  assert.equal(prefixScanSnapshot(root), before);
});

test("a human-only path and a generated copy refuse with exit 2 and move nothing", () => {
  const human = committed({ ...files("src", "b", 5), ".github/scripts/human-only-paths.json": JSON.stringify({ paths: [{ path: "src/b-f2.mjs" }] }) });
  const copy = committed({ ...files("src", "c", 5), ".sandcastle/c-f0.mjs": "" });
  for (const [root, re] of [[human, /human-only path/], [copy, /generated copies/]]) {
    const before = prefixScanSnapshot(root);
    const r = fix(root, "src");
    assert.equal(r.status, 2);
    assert.match(r.stdout, re);
    assert.equal(prefixScanSnapshot(root), before);
  }
});

test("an untracked file git mv cannot move refuses with exit 2 and moves nothing", () => {
  const root = committed({ ...files("src", "afkq", 5), ...files("src", "zeta", 5) });
  writeFileSync(join(root, "src", "zeta-f5.mjs"), "");
  const before = prefixScanSnapshot(root);
  const r = fix(root, "src");
  assert.equal(r.status, 2);
  assert.match(r.stdout, /refused src\/zeta: 1 file\(s\) are not in the index, so git mv cannot move them — git add them first: src\/zeta-f5\.mjs/);
  assert.equal(prefixScanSnapshot(root), before);
  assert.equal(existsSync(join(root, "src", "zeta")), false, "a refused run leaves no half-built target directory behind");
});

test("prefixes are reported in sorted order and --json is the same data", () => {
  const root = committed({ ...files("src", "zeta", 5), ...files("src", "alpha", 5) });
  const lines = fix(root, "src").stdout.split("\n").filter((l) => l.startsWith("moved"));
  assert.deepEqual(lines, ["moved 5 files with prefix alpha to directory alpha", "moved 5 files with prefix zeta to directory zeta"]);
  const json = committed({ ...files("src", "zeta", 5), ...files("src", "alpha", 5) });
  assert.deepEqual(JSON.parse(fix(json, "src", ["--json"]).stdout).moved.map((m) => m.prefix), ["alpha", "zeta"]);
});
