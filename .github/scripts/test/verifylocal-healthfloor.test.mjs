/**
 * Seam: .github/scripts/test/verifylocal-healthfloor.test.mjs — the health step's touched-file floor
 * (#682): the floor judges only what the range touches and still
 * survives at the head ref, so a file's pre-existing medium finding refuses a run that
 * edits it. A finding lands with its file:line, deletions never materialize, an empty
 * touched set skips the floor, a range over 300 files skips the ratchet and the floor runs in batches of 300, and the caller's real index is untouched.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { withFakeRepowise } from "./verifylocal-helpers.mjs";

function git(dir, args) {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
}

const treeListingFake = [
  `printf '%s\\n' "$@" >> "$FAKE_RW_LOG"`,
  `if [ "$5" = "introduced" ]; then git diff-tree --no-commit-id -r --name-only --root "\${3#*..}" >> "$FAKE_RW_TREE_LOG"; fi`,
  `exit 0`,
].join("\n");

test("#682: a touched file with a pre-existing medium finding refuses the run, with the finding's file:line in the log", () => {
  withFakeRepowise(
    (dir, args, runHealth) => {
      const r = runHealth({ VERIFY_HEAD: "feature" });
      assert.equal(r.status, 1, `a medium finding in a touched file must refuse, got:\n${r.out}`);
      assert.match(r.stdout, /FAIL health/);
      assert.match(r.stdout, /app\.mjs:3 tuned has cyclomatic complexity 9 \(introduced, medium\)/);
      assert.equal(args().length, 14, "the floor invocation is the one that refused");
    },
    0,
    [
      `printf '%s\\n' "$@" >> "$FAKE_RW_LOG"`,
      `if [ "$5" = "introduced" ]; then`,
      `  printf 'app.mjs:3 tuned has cyclomatic complexity 9 (introduced, medium)\\nGate failed: 1 finding(s) fail\\n'`,
      `  exit 1`,
      `fi`,
      `exit 0`,
    ].join("\n"),
  );
});

test("#682: an empty touched set skips the floor — no empty range is handed to repowise", () => {
  withFakeRepowise((dir, args, runHealth) => {
    const r = runHealth({ VERIFY_HEAD: "main" });
    assert.equal(r.status, 0, r.out);
    assert.match(r.stdout, /PASS health/);
    assert.match(r.stdout, /health floor: no touched file survives at main — nothing for the floor to judge/);
    assert.deepEqual(args(), ["health", "check", "main...main", "--fail-on", "worsened", "--fail-at", "high"]);
  });
});

test("#682: a deletion-only range skips the floor — a deleted file never materializes, so it never refuses", () => {
  withFakeRepowise((dir, args, runHealth) => {
    git(dir, ["rm", "-q", "base.txt"]);
    git(dir, ["commit", "-q", "-m", "delete the base file"]);
    const r = runHealth({ VERIFY_BASE: "feature", VERIFY_HEAD: "HEAD" });
    assert.equal(r.status, 0, r.out);
    assert.match(r.stdout, /PASS health/);
    assert.match(r.stdout, /health floor: no touched file survives at HEAD/);
    assert.equal(args().length, 7, "nothing survives at the head, so the floor has no second invocation");
  });
});

test("#682: deletions in the range are skipped while survivors are judged — the floor's set is app.mjs, never base.txt", () => {
  withFakeRepowise((dir, args, runHealth) => {
    git(dir, ["rm", "-q", "base.txt"]);
    git(dir, ["commit", "-q", "-m", "delete the base file"]);
    const r = runHealth({ VERIFY_HEAD: "feature", FAKE_RW_TREE_LOG: join(dir, "rw-tree.log") }, 0, treeListingFake);
    assert.equal(r.status, 0, r.out);
    assert.equal(readFileSync(join(dir, "rw-tree.log"), "utf8"), "app.mjs\n");
  }, 0, treeListingFake);
});

test("a range over 300 files skips the ratchet loudly and the floor judges it in batches of 300", () => {
  withFakeRepowise((dir, args, runHealth) => {
    for (let i = 0; i < 301; i++) writeFileSync(join(dir, `bulk-${i}.txt`), `${i}\n`);
    git(dir, ["checkout", "-q", "-b", "bulk"]);
    git(dir, ["add", ...Array.from({ length: 301 }, (_, i) => `bulk-${i}.txt`)]);
    git(dir, ["commit", "-q", "-m", "301 files"]);
    const r = runHealth({ VERIFY_BASE: "feature", VERIFY_HEAD: "HEAD", FAKE_RW_TREE_LOG: join(dir, "rw-tree.log") }, 0, treeListingFake);
    assert.equal(r.status, 0, r.out);
    assert.match(r.stdout, /PASS health/);
    assert.match(r.stdout, /health ratchet skipped: 301 changed files exceed the 300-file limit/);
    assert.match(r.stdout, /health floor: 300 touched file\(s\)/);
    assert.match(r.stdout, /health floor: 1 touched file\(s\)/);
    assert.ok(!args().includes("worsened"), "the two-sided ratchet is never handed an over-limit range");
    assert.equal(args().filter((a) => a === "introduced").length, 2, "two floor batches ran");
    const judged = readFileSync(join(dir, "rw-tree.log"), "utf8").trim().split("\n");
    assert.equal(judged.length, 301, "every touched file is judged in exactly one batch");
  }, 0, treeListingFake);
});

test("a failing batch refuses the run even when it is not the first", () => {
  withFakeRepowise((dir, args, runHealth) => {
    for (let i = 0; i < 301; i++) writeFileSync(join(dir, `bulk-${i}.txt`), `${i}\n`);
    git(dir, ["checkout", "-q", "-b", "bulk"]);
    git(dir, ["add", ...Array.from({ length: 301 }, (_, i) => `bulk-${i}.txt`)]);
    git(dir, ["commit", "-q", "-m", "301 files"]);
    const r = runHealth({ VERIFY_BASE: "feature", VERIFY_HEAD: "HEAD", FAKE_RW_COUNT: join(dir, "rw-count") });
    assert.equal(r.status, 1, r.out);
    assert.match(r.stdout, /FAIL health/);
  }, 0, [
    `printf '%s\\n' "$@" >> "$FAKE_RW_LOG"`,
    `echo x >> "$FAKE_RW_COUNT"`,
    `[ "$(wc -l < "$FAKE_RW_COUNT")" -eq 2 ] && exit 1`,
    `exit 0`,
  ].join("\n"));
});

test("#682: the step leaves the caller's real index untouched — staged content is byte-identical before and after", () => {
  withFakeRepowise((dir, args, runHealth) => {
    writeFileSync(join(dir, "app.mjs"), "export const STAGED = 3;\n");
    git(dir, ["add", "app.mjs"]);
    const staged = () => [
      spawnSync("git", ["ls-files", "-s"], { cwd: dir, encoding: "utf8" }).stdout,
      spawnSync("git", ["diff", "--cached"], { cwd: dir, encoding: "utf8" }).stdout,
    ];
    const before = staged();
    const r = runHealth({ VERIFY_HEAD: "feature" });
    assert.equal(r.status, 0, r.out);
    const after = staged();
    assert.deepEqual(after, before, "the floor's throwaway index must never touch the caller's index");
    assert.match(after[1], /STAGED/, "the staged change is still staged");
  });
});

test("the floor judges under the base's repowise rules and a change cannot widen its own", () => {
  withFakeRepowise((dir, args, runHealth) => {
    const rules = ".repowise/health-rules.json";
    const sh = (words) => spawnSync("git", words, { cwd: dir, encoding: "utf8" });
    const tracked = (body) => {
      mkdirSync(join(dir, ".repowise"), { recursive: true });
      writeFileSync(join(dir, rules), body);
      git(dir, ["add", "-A"]);
      git(dir, ["commit", "-q", "-m", "rules"]);
    };
    git(dir, ["checkout", "-q", "main"]);
    tracked('{"severity_overrides":{"complex_method":"low"}}\n');
    git(dir, ["checkout", "-q", "feature"]);
    git(dir, ["rebase", "-q", "main"]);
    tracked('{"disabled_biomarkers":["complex_method","large_method"]}\n');
    const r = runHealth({ VERIFY_HEAD: "feature" });
    assert.equal(r.status, 0, r.out);
    const [empty, commit] = args().at(-5).split("..");
    const pinned = sh(["rev-parse", `main:${rules}`]).stdout;
    assert.equal(sh(["rev-parse", `${empty}:${rules}`]).stdout, pinned, "the floor's base carries the base revision's rules");
    assert.equal(sh(["rev-parse", `${commit}:${rules}`]).stdout, pinned, "the judged commit carries them too, so the rules file is no part of the diff");
  });
});

test("#973: vendored vito/front-end files never reach the floor — the survivors alone are judged", () => {
  withFakeRepowise((dir, args, runHealth) => {
    mkdirSync(join(dir, "vito/front-end/src"), { recursive: true });
    writeFileSync(join(dir, "vito/front-end/src/big.tsx"), "export const a = 1;\n");
    git(dir, ["add", "."]);
    git(dir, ["commit", "-q", "-m", "vendored file"]);
    const r = runHealth({ VERIFY_HEAD: "HEAD", FAKE_RW_TREE_LOG: join(dir, "rw-tree.log") }, 0, treeListingFake);
    assert.equal(r.status, 0, r.out);
    assert.doesNotMatch(readFileSync(join(dir, "rw-tree.log"), "utf8"), /vito\/front-end/);
  }, 0, treeListingFake);
});
