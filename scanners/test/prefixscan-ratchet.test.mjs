/**
 * Seam: scanners/src/prefixscan.py (#842) — the baseline ratchet, the rebaseline
 * refusals and the stable, read-only output.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BASELINE, base, check, files, found, gitOrFail, scan, prefixScanSnapshot, prefixScanTree } from "./prefixscan-helpers.mjs";

const entries = (root) => JSON.parse(readFileSync(join(root, BASELINE), "utf8")).entries;

test("an entry added on top of main's baseline is refused", () => {
  const root = prefixScanTree({ ...files("src", "a", 5), ...files("src", "b", 5) });
  gitOrFail(root, ["init", "-b", "main"]);
  base(root, ["src/a"]);
  gitOrFail(root, ["add", "-A"]);
  gitOrFail(root, ["commit", "-m", "base"]);
  gitOrFail(root, ["checkout", "-b", "work"]);
  base(root, ["src/a", "src/b"]);
  const r = check(root);
  assert.equal(r.status, 1);
  assert.match(JSON.parse(r.stdout).problems.join("\n"), /added baseline entry: src\/b/);
});

test("rebaseline refuses a raise without reset and a reason, and drops stale entries", () => {
  const root = prefixScanTree({ ...files("src", "a", 5), ...files("src", "b", 5) });
  base(root, ["src/a", "src/gone"]);
  const refused = scan(root, ["--rebaseline"]);
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /shrink-only/);
  assert.equal(scan(root, ["--rebaseline", "--reset"]).status, 2);
  assert.equal(scan(root, ["--rebaseline", "--reset", "--grew-because", "new"]).status, 0);
  assert.deepEqual(entries(root), ["src/a", "src/b"]);
  const shrink = prefixScanTree(files("src", "a", 5));
  base(shrink, ["src/a", "src/gone"]);
  assert.equal(scan(shrink, ["--rebaseline"]).status, 0);
  assert.deepEqual(entries(shrink), ["src/a"]);
});

test("output is sorted and byte-identical across runs, --json has the stable shape, --check writes nothing", () => {
  const root = prefixScanTree({ ...files("test", "z", 5), ...files("src", "m", 5), ...files("afk-run/src", "q", 5) });
  base(root, ["afk-run/src/q", "src/m", "test/z"]);
  const before = prefixScanSnapshot(root);
  const one = check(root);
  assert.equal(one.stdout, check(root).stdout);
  assert.equal(prefixScanSnapshot(root), before);
  const got = found(one);
  assert.deepEqual(got.map((v) => `${v.dir}/${v.prefix}`), ["afk-run/src/q", "src/m", "test/z"]);
  for (const v of got) {
    assert.deepEqual(Object.keys(v), ["baselined", "clash", "dir", "files", "followsSource", "humanOnly", "prefix"]);
    assert.deepEqual(v.files, [...v.files].sort());
  }
  const plain = scan(root, ["--check"]);
  assert.match(plain.stdout, /^would move 5 files with prefix q to directory q \(in afk-run\/src\)/m);
  assert.equal(plain.stdout, scan(root, ["--check"]).stdout);
});

test("without a baseline on main the added-entry check says it was skipped", () => {
  const root = prefixScanTree(files("src", "a", 5));
  base(root, ["src/a"]);
  assert.match(check(root).stderr, /added-entry check was skipped/);
});
