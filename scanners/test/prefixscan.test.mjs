/**
 * Seam: scanners/src/prefixscan.py (#842) — the read-only prefix-grouping scanner (modules in scanners/src/prefixscanlib)
 * and its shrink-only baseline, driven against throwaway fixture trees.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { base, check, files, found, scan, prefixScanTree } from "./prefixscan-helpers.mjs";

test("four files sharing a prefix are clean, five are a violation", () => {
  const four = prefixScanTree(files("src", "afkq", 4));
  assert.equal(check(four).status, 0);
  const five = prefixScanTree(files("src", "afkq", 5));
  const r = check(five);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /baseline is missing/);
  base(five, []);
  const bad = check(five);
  assert.equal(bad.status, 1);
  assert.deepEqual(found(bad).map((v) => [v.prefix, v.dir, v.files.length]), [["afkq", "src", 5]]);
});

test("any depth named src or test is scanned, other folders are not", () => {
  const root = prefixScanTree({ ...files("afk-run/src", "a", 5), ...files("herdr/test", "b", 5), ...files("docs", "c", 9), ...files("lib", "d", 9) });
  base(root, []);
  assert.deepEqual(found(check(root)).map((v) => `${v.dir}/${v.prefix}`), ["afk-run/src/a", "herdr/test/b"]);
});

test("the longest prefix that still holds five wins and the leftovers regroup", () => {
  const root = prefixScanTree({ ...files("src", "herdr-broker", 5), ...files("src", "herdr-ladder", 1), ...Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`src/herdr-x${i}.mjs`, ""])) });
  base(root, []);
  const got = found(check(root));
  assert.deepEqual(got.map((v) => [v.prefix, v.files.length]), [["herdr", 6], ["herdr-broker", 5]]);
  assert.ok(got[0].files.every((f) => !f.startsWith("herdr-broker-")));
});

test("a tail below the floor after the last group is reported as nothing", () => {
  const root = prefixScanTree({ ...files("src", "herdr-broker", 5), ...files("src", "herdr-x", 5), ...files("src", "tail", 2) });
  base(root, []);
  const got = found(check(root));
  assert.deepEqual(got.map((v) => [v.prefix, v.files.length]).sort(), [["herdr-broker", 5], ["herdr-x", 5]]);
  assert.ok(got.every((v) => v.files.every((f) => !f.startsWith("tail-"))));
});

test("a partial token never forms a prefix", () => {
  const root = prefixScanTree(Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`src/afk${"abcdef"[i]}-x.mjs`, ""])));
  base(root, []);
  assert.deepEqual(found(check(root)), []);
});

test("an existing directory or a file named <prefix>.* is a name clash", () => {
  const dir = prefixScanTree({ ...files("src", "a", 5), "src/a/keep.mjs": "" });
  const file = prefixScanTree({ ...files("src", "a", 5), "src/a.test.mjs": "" });
  for (const [root, clash] of [[dir, "a"], [file, "a.test.mjs"]]) {
    base(root, ["src/a"]);
    const r = check(root);
    assert.equal(r.status, 0);
    assert.equal(found(r)[0].clash, clash);
    assert.match(scan(root, ["--check"]).stdout, /name clash for prefix a in src/);
  }
});

test("a new subdirectory is rescanned only for a longer shared prefix", () => {
  const flat = prefixScanTree({ ...files("src/a", "a", 9) });
  base(flat, []);
  assert.deepEqual(found(check(flat)), []);
  const longer = prefixScanTree({ ...files("src/a", "a-b", 5) });
  base(longer, []);
  assert.deepEqual(found(check(longer)).map((v) => `${v.dir}/${v.prefix}`), ["src/a/a-b"]);
});

test("excluded trees are never scanned and a derived copy follows its source", () => {
  const root = prefixScanTree({ ...files("node_modules/x/src", "a", 6), ...files("harness/fixtures/t/src", "a", 6), ...files("tmp/src", "a", 6), ...files(".sandcastle", "afkq", 6), ...files("afk-run/src", "afkq", 5) });
  base(root, ["afk-run/src/afkq"]);
  const r = check(root);
  assert.equal(r.status, 0);
  assert.deepEqual(found(r).map((v) => v.dir), ["afk-run/src"]);
  assert.equal(found(r)[0].followsSource.length, 6);
  assert.match(scan(root, ["--check"]).stdout, /\.sandcastle copy follows its source/);
});

test("a prefix living only in a human-only path is reported as permanently baselined", () => {
  const spec = files("test", "locked", 5);
  const paths = Object.keys(spec).map((path) => ({ path }));
  const root = prefixScanTree({ ...spec, ".github/scripts/human-only-paths.json": JSON.stringify({ paths }) });
  base(root, ["test/locked"]);
  assert.equal(found(check(root))[0].humanOnly, true);
  const out = scan(root, ["--check"]).stdout;
  assert.match(out, /human-only, baselined permanently/);
  assert.doesNotMatch(out, /fix:/);
});

test("a stale entry and an unbaselined violation are both refused", () => {
  const root = prefixScanTree(files("src", "a", 5));
  base(root, ["src/a", "src/gone"]);
  const r = check(root);
  assert.equal(r.status, 1);
  assert.deepEqual(JSON.parse(r.stdout).problems.map((p) => p.split(":")[0]), ["stale baseline entry"]);
  base(root, []);
  assert.deepEqual(JSON.parse(check(root).stdout).problems.map((p) => p.split(":")[0]), ["new violation"]);
});
