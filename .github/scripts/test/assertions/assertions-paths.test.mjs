import assert from "node:assert/strict";

import { test } from "node:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseHunks } from "../../../../.github/scripts/assertions-gate.mjs";
import { runAssertionsGate, withAssertionsRepo, change } from "./assertions-helpers.mjs";

const BARE = 'import { test } from "node:test";\ntest("asserts nothing", () => {\n  const x = 1;\n});\n';

test("#2146: a non-ASCII changed test filename is keyed by its real path, not by its C-escape", () => {
  withAssertionsRepo((dir, g) => {
    change(dir, g, "caf\u00e9.test.mjs", BARE);
    const r = runAssertionsGate(["--base", "main"], dir);
    assert.equal(r.status, 1, r.out);
    assert.match(r.stdout, /REFUSED caf\u00e9\.test\.mjs:2 — "asserts nothing"/);
  });
});

test("#2146: a path holding a quote is C-quoted whatever core.quotePath says, and still refused", () => {
  withAssertionsRepo((dir, g) => {
    change(dir, g, 'caf"\u00e9.test.mjs', BARE);
    const r = runAssertionsGate(["--base", "main"], dir);
    assert.equal(r.status, 1, r.out);
    assert.match(r.stdout, /REFUSED caf"é\.test\.mjs:2/);
  });
});

test("#2146: a file block whose name line names no prefixed path is a refusal, not a zero-file pass", () => {
  const diff = ["diff --git x.test.mjs x.test.mjs", "--- x.test.mjs", "+++ x.test.mjs", "@@ -0,0 +1 @@", '+test("x", () => {});'].join("\n");
  assert.throws(() => parseHunks(diff), /no readable name line/);
});

test("#2146: a name git pads with a trailing TAB is keyed by its real path, not by the padding", () => {
  withAssertionsRepo((dir, g) => {
    change(dir, g, "sp ace.test.mjs", BARE);
    const r = runAssertionsGate(["--base", "main"], dir);
    assert.equal(r.status, 1, r.out);
    assert.match(r.stdout, /REFUSED sp ace\.test\.mjs:2 — "asserts nothing"/);
  });
});

test("#2146: a rename carrying edits is keyed once, under its new name", () => {
  withAssertionsRepo((dir, g) => {
    g(["checkout", "-q", "main"]);
    change(dir, g, "one.test.mjs", BARE);
    g(["checkout", "-q", "-B", "feature"]);
    g(["mv", "one.test.mjs", "two.test.mjs"]);
    writeFileSync(join(dir, "two.test.mjs"), `${BARE}test("a second bare block", () => {\n  const y = 2;\n});\n`);
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "rename it"]);
    const r = runAssertionsGate(["--base", "main"], dir);
    assert.equal(r.status, 1, r.out);
    assert.match(r.stdout, /REFUSED two\.test\.mjs:5 — "a second bare block"/, r.out);
    assert.match(r.stdout, /assertions: 1 flagged block\(s\), 0 unparsable file\(s\)/, r.out);
    assert.doesNotMatch(r.stdout, /one\.test\.mjs/, r.out);
  });
});

test("#2146: a content line wearing a header shape mid-hunk neither re-keys the file nor refuses", () => {
  const diff = ["diff --git a/x.test.mjs b/x.test.mjs", "--- a/x.test.mjs", "+++ b/x.test.mjs", "@@ -1,2 +1 @@", "+++ b/evil.test.mjs", "--- a/ghost.test.mjs", "+test('t', () => {});"].join("\n");
  const files = parseHunks(diff);
  assert.deepEqual([...files.keys()], ["x.test.mjs"], `a name line is read only before the section's first hunk, so hunk content cannot open a file of its own: ${JSON.stringify([...files.keys()])}`);
  assert.equal(files.get("x.test.mjs").hunks.length, 1);
});

test("#2146: a deletion is keyed by its old path and a new file by its own", () => {
  withAssertionsRepo((dir, g) => {
    change(dir, g, "gone.test.mjs", BARE);
    g(["rm", "-q", "gone.test.mjs"]);
    g(["commit", "-q", "-m", "drop it"]);
    const r = runAssertionsGate(["--base", "main"], dir);
    assert.equal(r.status, 0, r.out);
    assert.match(r.stdout, /0 in-scope block\(s\) across 0 changed test file\(s\)/);
  });
});