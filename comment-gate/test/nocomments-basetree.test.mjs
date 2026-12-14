/**
 * Seam: --base judges the COMMITTED tree, never the worktree — the content it
 * reads and the line numbers it reports both come from the tip the range names,
 * so uncommitted dirt cannot delete, shift, or invent a finding (#2065). Sibling
 * to ./nocomments-scope.test.mjs; the repo factory and in-repo check runner live
 * in ./lib/gate-harness.mjs.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkIn, flaggedLines, withTempRepo } from "./lib/gate-harness.mjs";

test("scoping: --base reads the committed tree, so uncommitted dirt cannot hide a committed comment (#2065)", () => {
  withTempRepo((dir, g) => {
    const base = g(["rev-parse", "HEAD"]).trim();
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\n# pre-existing header\necho base\n# committed dirt\necho more\n");
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "adds the comment"]);
    assert.equal(checkIn(dir, ["--base", base]).status, 1, "a clean tree flags the committed comment");

    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\n# pre-existing header\necho base\necho more\n");
    assert.equal(checkIn(dir, ["--base", base]).status, 1,
      "deleting the committed line in the worktree must not take its finding with it");

    g(["add", "-A"]);
    assert.equal(checkIn(dir, ["--base", base]).status, 1, "staging that deletion must not hide it either");

    rmSync(join(dir, "app.sh"));
    assert.equal(checkIn(dir, ["--base", base]).status, 1, "deleting the whole file in the worktree must not hide it");
  });
});

test("scoping: --base reports the committed line numbers, so a worktree edit cannot shift a finding away (#2065)", () => {
  withTempRepo((dir, g) => {
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\necho base\n");
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "drops the header comment"]);
    const base = g(["rev-parse", "HEAD"]).trim();
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\n# committed dirt\necho base\n");
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "adds the comment"]);
    writeFileSync(join(dir, "app.sh"), "\n\n#!/bin/sh\n# committed dirt\necho base\n");
    const r = checkIn(dir, ["--base", base]);
    assert.equal(r.status, 1, `the comment sits at line 4 on disk and line 2 in the commit, got:\n${r.stdout}${r.stderr}`);
    assert.deepEqual(flaggedLines(r), [2], "the finding keeps the line number the committed range names");
  });
});

test("scoping: --base judges committed lines only, so a worktree edit cannot add a finding either (#2065)", () => {
  withTempRepo((dir, g) => {
    const base = g(["rev-parse", "HEAD"]).trim();
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\necho base\nexport ZZ=1\n");
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "adds a code line"]);
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\necho base\n# worktree-only dirt\nexport ZZ=1\n");
    assert.equal(checkIn(dir, ["--base", base]).status, 0,
      "the comment is in no commit, so the committed range judges nothing — the pushed range is what --base answers for");
    assert.equal(checkIn(dir, ["app.sh"]).status, 1, "the same file's worktree comment is the whole-file mode's finding");
  });
});

test("scoping: a gitlink in the committed range carries no bytes to scan, so it costs the range no finding (#2065)", () => {
  withTempRepo((dir, g) => {
    const base = g(["rev-parse", "HEAD"]).trim();
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\n# pre-existing header\necho base\n# committed dirt\necho more\n");
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "adds the comment"]);
    g(["update-index", "--add", "--cacheinfo", `160000,${"a".repeat(40)},vendor`]);
    g(["commit", "-q", "-m", "records a gitlink"]);
    const r = checkIn(dir, ["--base", base]);
    assert.equal(r.status, 1,
      `a path with no committed bytes must not abort the run and take the range's findings with it, got:\n${r.stdout}${r.stderr}`);
    assert.deepEqual(flaggedLines(r), [4], "the gitlink neither moves nor swallows the finding");
  });
});

