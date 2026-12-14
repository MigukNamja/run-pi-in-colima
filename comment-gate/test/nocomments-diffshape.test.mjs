/**
 * Seam: the diff-shape regressions for #2062 — the argv pin that keeps the
 * gate's diff readable under a hostile git config, and the parser that
 * refuses a header it cannot read instead of answering clean. The parser
 * half drives collectAddedRanges directly; the gate half drives the real
 * tool through a throwaway repo.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { collectAddedRanges } from "../src/nocomments/git-diff.mjs";
import { withTempRepo, checkIn } from "./lib/gate-harness.mjs";

const TAB = "\t";
const BANNED = "// BANNED COMMENT that must be caught by the gate";

function rangeKeysOf(diffOut) {
  return [...collectAddedRanges(diffOut).keys()];
}

test("a git-padded space name parses to the path the -z record names", () => {
  const padded = `diff --git a/has space.mjs b/has space.mjs\n--- a/has space.mjs${TAB}\n+++ b/has space.mjs${TAB}\n@@ -0,0 +1 @@\n+x\n`;
  assert.deepEqual(rangeKeysOf(padded), ["has space.mjs"], `the padded header keyed the file as ${JSON.stringify(rangeKeysOf(padded))}, so it never met the -z record's "has space.mjs" and every added line in it was skipped`);
});

test("a name git both C-quotes and TAB-pads decodes to one path", () => {
  const both = `diff --git "a/sp caf\\"x.mjs" "b/sp caf\\"x.mjs"\n+++ "b/sp caf\\"x.mjs"${TAB}\n@@ -0,0 +1 @@\n+x\n`;
  assert.deepEqual(rangeKeysOf(both), ['sp caf"x.mjs'], `the quoted-and-padded header keyed the file as ${JSON.stringify(rangeKeysOf(both))} instead of the raw path, so its added lines went to nobody`);
});

test("an added hunk under no readable header refuses rather than reporting clean", () => {
  const mangled = {
    "noprefix header, which carries no b/ for the parser to match": "diff --git a.mjs a.mjs\n--- a.mjs\n+++ a.mjs\n@@ -0,0 +1 @@\n+x\n",
    "mnemonic-prefix header, which opens i/ and w/ instead of a/ and b/": "diff --git i/a.mjs w/a.mjs\n--- i/a.mjs\n+++ w/a.mjs\n@@ -0,0 +1 @@\n+x\n",
    "colour-escaped header, which the +++ match cannot see through": "diff --git \u001b[1ma.mjs\u001b[m b/a.mjs\n\u001b[1m+++ b/a.mjs\u001b[m\n@@ -0,0 +1 @@\n+x\n",
  };
  for (const [shape, diffOut] of Object.entries(mangled)) {
    assert.throws(() => collectAddedRanges(diffOut), (e) => /no readable/.test(e.message), `the ${shape} answered no ranges and no error, so the gate passed added lines it never read`);
  }
});

test("a diff shape that carries no added-line header stays quiet", () => {
  const quiet = {
    "empty diff": "",
    "deletion, whose +++ names /dev/null": "diff --git a/d.mjs b/d.mjs\ndeleted file mode 100644\n--- a/d.mjs\n+++ /dev/null\n@@ -1 +0,0 @@\n-x\n",
    "mode-only change, which carries no header and no hunk": "diff --git a/m.mjs b/m.mjs\nold mode 100644\nnew mode 100755\n",
    "rename with no content change": "diff --git a/r1.mjs b/r2.mjs\nsimilarity index 100%\nrename from r1.mjs\nrename to r2.mjs\n",
    "binary file, which carries no header and no hunk": "diff --git a/bin.mjs b/bin.mjs\nindex 111..222\nBinary files a/bin.mjs and b/bin.mjs differ\n",
    "unmerged index, which answers one line and no diff": "* Unmerged path c.mjs\n",
  };
  for (const [shape, diffOut] of Object.entries(quiet)) {
    assert.doesNotThrow(() => collectAddedRanges(diffOut), `the parser refused a ${shape}, so a shape git answers legitimately would fail the gate instead of passing it`);
  }
});

const HOSTILE = [
  ["diff.noprefix", "true"],
  ["diff.mnemonicPrefix", "true"],
  ["color.diff", "always"],
  ["color.ui", "always"],
  ["diff.srcPrefix", "XX/"],
  ["diff.dstPrefix", "YY/"],
  ["diff.interHunkContext", "5"],
  ["diff.relative", "true"],
  ["core.quotePath", "true"],
];

function seededRepo(dir, g) {
  writeFileSync(join(dir, "seed.txt"), "seed\n");
  g(["add", "seed.txt"]);
  g(["commit", "-q", "-m", "base"]);
}

function stagedSpacePath(dir, g) {
  seededRepo(dir, g);
  writeFileSync(join(dir, "has space.mjs"), `export const a=1;\n${BANNED}\n`);
  g(["add", "has space.mjs"]);
}

test("a staged path with a space is checked, not skipped", () => {
  withTempRepo((dir, g) => {
    stagedSpacePath(dir, g);
    const r = checkIn(dir, ["--staged"]);
    assert.equal(r.status, 1, `the gate exited ${r.status} with stdout ${JSON.stringify(r.stdout)} over a staged "has space.mjs" carrying a banned comment on line 2; a padded header that never meets the -z record skips every added line in the file`);
    assert.match(r.stdout, /^has space\.mjs:2: /, `the finding did not name the padded path at line 2: ${JSON.stringify(r.stdout)}`);
  });
});

test("every hostile diff-config key still yields the finding", () => {
  for (const [key, value] of HOSTILE) {
    withTempRepo((dir, g) => {
      stagedSpacePath(dir, g);
      g(["config", key, value]);
      const r = checkIn(dir, ["--staged"]);
      assert.equal(r.status, 1, `with ${key}=${value} the gate exited ${r.status} over a staged "has space.mjs" carrying a banned comment on line 2: ${JSON.stringify(r.stdout)}${r.stderr}`);
      assert.match(r.stdout, /^has space\.mjs:2: /, `with ${key}=${value} the finding lost its path or its line: ${JSON.stringify(r.stdout)}`);
    });
  }
});

test("diff.relative cannot make the entry paths relative to a subdirectory", () => {
  withTempRepo((dir, g) => {
    seededRepo(dir, g);
    mkdirSync(join(dir, "sub"), { recursive: true });
    writeFileSync(join(dir, "sub", "has space.mjs"), `export const a=1;\n${BANNED}\n`);
    g(["add", "sub"]);
    g(["config", "diff.relative", "true"]);
    const r = checkIn(dir, ["--staged"], "sub");
    assert.equal(r.status, 1, `with diff.relative=true and the check run from a subdirectory the gate exited ${r.status}: ${JSON.stringify(r.stdout)}${r.stderr}`);
    assert.match(r.stdout, /^sub\/has space\.mjs:2: /, `the cwd-relative path never met the repo-root index path, so the entry could not be read: ${JSON.stringify(r.stdout)}${r.stderr}`);
  });
});

test("hostile config carried in the environment still yields the finding", () => {
  const env = { GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: "diff.noprefix", GIT_CONFIG_VALUE_0: "true", GIT_CONFIG_KEY_1: "color.diff", GIT_CONFIG_VALUE_1: "always" };
  withTempRepo((dir, g) => {
    stagedSpacePath(dir, g);
    const r = checkIn(dir, ["--staged"], undefined, env);
    assert.equal(r.status, 1, `with GIT_CONFIG_COUNT carrying diff.noprefix and color.diff the gate exited ${r.status}: ${JSON.stringify(r.stdout)}${r.stderr}`);
    assert.match(r.stdout, /^has space\.mjs:2: /, `the env-carried config lost the finding's path or line: ${JSON.stringify(r.stdout)}`);
  });
});

test("a textconv driver cannot empty the diff the gate reads", () => {
  withTempRepo((dir, g) => {
    stagedSpacePath(dir, g);
    writeFileSync(join(dir, "up.sh"), "#!/bin/sh\ncat \"$1\"\n");
    g(["add", "up.sh"]);
    writeFileSync(join(dir, ".gitattributes"), "*.mjs diff=up\n");
    g(["add", ".gitattributes"]);
    g(["config", "diff.up.textconv", "./up.sh"]);
    const r = checkIn(dir, ["--staged"]);
    assert.equal(r.status, 1, `a configured textconv driver emptied the -U0 diff and the gate exited ${r.status} over a staged file it was asked to check: ${JSON.stringify(r.stdout)}${r.stderr}`);
  });
});

test("an inter-hunk-context setting cannot widen the added range", () => {
  withTempRepo((dir, g) => {
    writeFileSync(join(dir, "seed.txt"), "seed\n");
    g(["add", "seed.txt"]);
    g(["commit", "-q", "-m", "base"]);
    const lines = Array.from({ length: 40 }, (_, i) => `export const v${i}=${i};`);
    lines[4] = BANNED;
    writeFileSync(join(dir, "big.mjs"), `${lines.join("\n")}\n`);
    g(["add", "big.mjs"]);
    g(["commit", "-q", "-m", "add"]);
    lines[2] = "export const edited = 2;";
    lines[6] = "export const edited = 6;";
    writeFileSync(join(dir, "big.mjs"), `${lines.join("\n")}\n`);
    g(["add", "big.mjs"]);
    g(["config", "diff.interHunkContext", "3"]);
    const r = checkIn(dir, ["--staged"]);
    assert.equal(r.status, 0, `with diff.interHunkContext=3 the gate merged two -U0 hunks into one range that counted the untouched banned line 5 as added, and exited ${r.status}: ${JSON.stringify(r.stdout)}`);
  });
});