/**
 * Seam: the comment gate's scoping — staged-vs-worktree selection, merge
 * bases, added-lines-only attribution, C-quoted path decoding — pinned
 * against a throwaway git repo driving the real tool (part of the
 * comment-gate/src/nocomments.mjs spec family); the repo factory and the
 * in-repo check runner live in ./lib/gate-harness.mjs.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkIn, flaggedLines, withTempRepo } from "./lib/gate-harness.mjs";

/** ----- scoping ----- */test("scoping: .sandcastle/main.mts is back IN gate scope (#279) — sibling scaffold files stay in scope too", () => {
  withTempRepo((dir, g) => {
    mkdirSync(join(dir, ".sandcastle"), { recursive: true });
    writeFileSync(join(dir, ".sandcastle", "main.mts"), "import { run } from \"@earendil-works/pi-coding-agent\";\n// comment the stock-init pipeline emits\nrun();\n");
    writeFileSync(join(dir, ".sandcastle", "afklock.mjs"), "export const LOCK = 1; // nope\n");
    g("add", "-A");
    g("commit", "-q", "-m", "scaffold");
    const r = checkIn(dir, ["--all", "--json"]);
    assert.equal(r.status, 1, "the scaffold files must stay in scope");
    const findings = JSON.parse(r.stdout);
    const flagged = findings.map((f) => f.file);
    assert.ok(flagged.includes(".sandcastle/afklock.mjs"), "the sibling scaffold file must stay in scope");
    assert.ok(flagged.includes(".sandcastle/main.mts"),
      "main.mts must be IN scope since #279 — the generator's comment-strip post-pass emits it comment-free, so a comment there is a real finding");
  });
});

test("scoping: --all inventories from the repo root, not the caller's cwd", () => {
  withTempRepo((dir, g) => {
    mkdirSync(join(dir, "deep", "deeper"), { recursive: true });
    writeFileSync(join(dir, "deep", "deeper", "app.sh"), "#!/bin/sh\necho deep\n");
    writeFileSync(join(dir, "outer.sh"), "#!/bin/sh\n# banned outside the cwd\necho outer\n");
    g("add", "-A");
    g("commit", "-q", "-m", "nested");
    const fromRoot = checkIn(dir, ["--all", "--json"]);
    const fromDeep = checkIn(dir, ["--all", "--json"], "deep/deeper");
    assert.equal(fromRoot.status, 1, `the repo-root run must flag outer.sh, got:\n${fromRoot.stdout}${fromRoot.stderr}`);
    assert.equal(fromDeep.status, fromRoot.status,
      `a run from deep/deeper must flag the same file as the repo-root run, got:\n${fromDeep.stdout}${fromDeep.stderr}`);
    assert.deepEqual(JSON.parse(fromDeep.stdout), JSON.parse(fromRoot.stdout),
      "--all must not depend on the directory the caller happens to be standing in");
  });
});

test("scoping: --base flags comment lines re-added after the merge-base; ancestor tips pass degenerately", () => {
  withTempRepo((dir, g) => {
    const shaA = g("rev-parse", "HEAD").trim();
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\necho clean\n");
    g("add", "-A");
    g("commit", "-q", "-m", "strip");
    const shaB = g("rev-parse", "HEAD").trim();
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\necho clean\n# re-added comment\n");
    g("add", "-A");
    g("commit", "-q", "-m", "re-add");
    const shaC = g("rev-parse", "HEAD").trim();
    const r = checkIn(dir, ["--base", shaA]);
    assert.equal(r.status, 1, "a comment re-added after the merge-base must be flagged");
    assert.match(r.stdout, /app\.sh/);
    g("checkout", "-q", shaB);
    const deg = checkIn(dir, ["--base", shaC]);
    assert.equal(deg.status, 0, "an ancestor tip diffs empty against its own merge-base and passes degenerately");
  });
});

test("scoping: --staged flags only added lines and reads the INDEX, not the worktree", () => {
  withTempRepo((dir, g) => {
    /** staged change adds ONE clean line to app.sh — but the worktree copy is */
    /** dirtied with a comment AFTER staging; the gate must see the index. */
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\n# pre-existing header\necho base\necho staged-clean\n");
    g("add", "app.sh");
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\n# pre-existing header\necho base\n# worktree-only dirt\necho staged-clean\n");
    let r = checkIn(dir, ["--staged"]);
    assert.equal(r.status, 0, `index is clean; tool said:\n${r.stdout}${r.stderr}`);

    /** now stage the comment: flagged even though HEAD already carries comments */
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\n# pre-existing header\necho base\n# worktree-only dirt\necho staged-clean\n");
    g("add", "app.sh");
    r = checkIn(dir, ["--staged"]);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /# worktree-only dirt/);
    assert.doesNotMatch(r.stdout, /# pre-existing header/);

    /** whole-file mode on the same file flags BOTH (audit surface) */
    r = checkIn(dir, ["app.sh"]);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /# pre-existing header/);
    assert.match(r.stdout, /# worktree-only dirt/);
  });
});

test("scoping: --base flags only lines added since the merge base", () => {
  withTempRepo((dir, g) => {
    const base = g("rev-parse", "HEAD").trim();
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\n# pre-existing header\necho base\n# new dirt\necho more\n");
    g("add", "-A");
    g("commit", "-q", "-m", "adds a comment");
    let r = checkIn(dir, ["--base", base]);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /# new dirt/);
    assert.doesNotMatch(r.stdout, /# pre-existing header/);

    r = checkIn(dir, ["--base", "HEAD"]);
    assert.equal(r.status, 0, "no lines added since HEAD → clean");
  });
});

test("scoping: --base reads the committed tree, so uncommitted dirt cannot hide a committed comment (#2065)", () => {
  withTempRepo((dir, g) => {
    const base = g("rev-parse", "HEAD").trim();
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\n# pre-existing header\necho base\n# committed dirt\necho more\n");
    g("add", "-A");
    g("commit", "-q", "-m", "adds the comment");
    assert.equal(checkIn(dir, ["--base", base]).status, 1, "a clean tree flags the committed comment");

    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\n# pre-existing header\necho base\necho more\n");
    assert.equal(checkIn(dir, ["--base", base]).status, 1,
      "deleting the committed line in the worktree must not take its finding with it");

    g("add", "-A");
    assert.equal(checkIn(dir, ["--base", base]).status, 1, "staging that deletion must not hide it either");

    rmSync(join(dir, "app.sh"));
    assert.equal(checkIn(dir, ["--base", base]).status, 1, "deleting the whole file in the worktree must not hide it");
  });
});

test("scoping: --base reports the committed line numbers, so a worktree edit cannot shift a finding away (#2065)", () => {
  withTempRepo((dir, g) => {
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\necho base\n");
    g("add", "-A");
    g("commit", "-q", "-m", "drops the header comment");
    const base = g("rev-parse", "HEAD").trim();
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\n# committed dirt\necho base\n");
    g("add", "-A");
    g("commit", "-q", "-m", "adds the comment");
    writeFileSync(join(dir, "app.sh"), "\n\n#!/bin/sh\n# committed dirt\necho base\n");
    const r = checkIn(dir, ["--base", base]);
    assert.equal(r.status, 1, `the comment sits at line 4 on disk and line 2 in the commit, got:\n${r.stdout}${r.stderr}`);
    assert.deepEqual(flaggedLines(r), [2], "the finding keeps the line number the committed range names");
  });
});

test("scoping: --base judges committed lines only, so a worktree edit cannot add a finding either (#2065)", () => {
  withTempRepo((dir, g) => {
    const base = g("rev-parse", "HEAD").trim();
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\necho base\nexport ZZ=1\n");
    g("add", "-A");
    g("commit", "-q", "-m", "adds a code line");
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\necho base\n# worktree-only dirt\nexport ZZ=1\n");
    assert.equal(checkIn(dir, ["--base", base]).status, 0,
      "the comment is in no commit, so the committed range judges nothing — the pushed range is what --base answers for");
    assert.equal(checkIn(dir, ["app.sh"]).status, 1, "the same file's worktree comment is the whole-file mode's finding");
  });
});

test("scoping: a gitlink in the committed range carries no bytes to scan, so it costs the range no finding (#2065)", () => {
  withTempRepo((dir, g) => {
    const base = g("rev-parse", "HEAD").trim();
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\n# pre-existing header\necho base\n# committed dirt\necho more\n");
    g("add", "-A");
    g("commit", "-q", "-m", "adds the comment");
    g("update-index", "--add", "--cacheinfo", `160000,${"a".repeat(40)},vendor`);
    g("commit", "-q", "-m", "records a gitlink");
    const r = checkIn(dir, ["--base", base]);
    assert.equal(r.status, 1,
      `a path with no committed bytes must not abort the run and take the range's findings with it, got:\n${r.stdout}${r.stderr}`);
    assert.deepEqual(flaggedLines(r), [4], "the gitlink neither moves nor swallows the finding");
  });
});

test("scoping: re-adding a moved comment line is flagged (new-line scoping)", () => {
  withTempRepo((dir, g) => {
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\necho base\n");
    g("add", "-A");
    g("commit", "-q", "-m", "drop the comment");
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\n# pre-existing header\necho base\n");
    g("add", "-A");
    const r = checkIn(dir, ["--staged"]);
    assert.equal(r.status, 1, "re-adding the dropped comment must be flagged");
    assert.match(r.stdout, /# pre-existing header/);
  });
});

test("scoping: deletions-only staged changes are clean", () => {
  withTempRepo((dir, g) => {
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\necho base\n");
    g("add", "-A");
    const r = checkIn(dir, ["--staged"]);
    assert.equal(r.status, 0);
  });
});

test("scoping: C-quoted diff paths are gated — header decoded, no cross-file misattribution (#297)", () => {
  withTempRepo((dir, g) => {
    /** git C-quotes the non-ASCII path in textual diffs (default
     *  core.quotepath). The staged change adds one clean line to plain.mjs
     *  (whose BASE carries a banned comment) and one banned comment to the
     *  quoted-name file — an undecoded header drops the quoted file's ranges
     *  and pins its hunks onto plain.mjs, flagging the untouched base line
     *  while the real violation ships. */
    writeFileSync(join(dir, "plain.mjs"), "const a = 1;\n// pre-existing\nconst b = 2;\n");
    g("add", "-A");
    g("commit", "-q", "-m", "base");
    writeFileSync(join(dir, "plain.mjs"), "const a = 1;\n// pre-existing\nconst b = 2;\nconst c = 3;\n");
    writeFileSync(join(dir, "評論.mjs"), "const z = 1;\n// banned in quoted path\n");
    g("add", "-A");
    const r = checkIn(dir, ["--staged"]);
    assert.equal(r.status, 1, `the quoted-path comment must be flagged, got:\n${r.stdout}${r.stderr}`);
    assert.ok(r.stdout.startsWith("評論.mjs:2"), `finding must be attributed to the quoted file, got:\n${r.stdout}`);
    assert.deepEqual(flaggedLines(r), [2]);
    assert.doesNotMatch(r.stdout, /plain\.mjs/, "plain.mjs must contribute no finding");
    assert.doesNotMatch(r.stdout, /pre-existing/, "the untouched base line must not be flagged");
  });
});

test("scoping: --base (the CI floor) gates quote-char and backslash-quoted paths too (#297)", () => {
  withTempRepo((dir, g) => {
    const base = g("rev-parse", "HEAD").trim();
    writeFileSync(join(dir, "q\".mjs"), "const q = 1;\n// banned in quote-char path\n");
    writeFileSync(join(dir, "back\\slash.mjs"), "const b = 1;\n// banned in backslash path\n");
    g("add", "-A");
    g("commit", "-q", "-m", "quoted names");
    const r = checkIn(dir, ["--base", base]);
    assert.equal(r.status, 1, `quoted paths must be gated on the CI layer, got:\n${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /q"\.mjs:2/);
    assert.match(r.stdout, /back\\slash\.mjs:2/);
  });
});
