/**
 * Seam: the comment gate's scoping — staged-vs-worktree selection, merge
 * bases, added-lines-only attribution, C-quoted path decoding — pinned
 * against a throwaway git repo driving the real tool (part of the
 * comment-gate/src/nocomments.mjs spec family); the repo factory and the
 * in-repo check runner live in ./lib/gate-harness.mjs.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkIn, flaggedLines, withTempRepo } from "./lib/gate-harness.mjs";

/** ----- scoping ----- */test("scoping: .sandcastle/main.mts is back IN gate scope (#279) — sibling scaffold files stay in scope too", () => {
  withTempRepo((dir, g) => {
    mkdirSync(join(dir, ".sandcastle"), { recursive: true });
    writeFileSync(join(dir, ".sandcastle", "main.mts"), "import { run } from \"@earendil-works/pi-coding-agent\";\n// comment the stock-init pipeline emits\nrun();\n");
    writeFileSync(join(dir, ".sandcastle", "afklock.mjs"), "export const LOCK = 1; // nope\n");
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "scaffold"]);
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
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "nested"]);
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
    const shaA = g(["rev-parse", "HEAD"]).trim();
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\necho clean\n");
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "strip"]);
    const shaB = g(["rev-parse", "HEAD"]).trim();
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\necho clean\n# re-added comment\n");
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "re-add"]);
    const shaC = g(["rev-parse", "HEAD"]).trim();
    const r = checkIn(dir, ["--base", shaA]);
    assert.equal(r.status, 1, "a comment re-added after the merge-base must be flagged");
    assert.match(r.stdout, /app\.sh/);
    g(["checkout", "-q", shaB]);
    const deg = checkIn(dir, ["--base", shaC]);
    assert.equal(deg.status, 0, "an ancestor tip diffs empty against its own merge-base and passes degenerately");
  });
});

test("scoping: --staged flags only added lines and reads the INDEX, not the worktree", () => {
  withTempRepo((dir, g) => {
    /** staged change adds ONE clean line to app.sh — but the worktree copy is */
    /** dirtied with a comment AFTER staging; the gate must see the index. */
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\n# pre-existing header\necho base\necho staged-clean\n");
    g(["add", "app.sh"]);
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\n# pre-existing header\necho base\n# worktree-only dirt\necho staged-clean\n");
    let r = checkIn(dir, ["--staged"]);
    assert.equal(r.status, 0, `index is clean; tool said:\n${r.stdout}${r.stderr}`);

    /** now stage the comment: flagged even though HEAD already carries comments */
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\n# pre-existing header\necho base\n# worktree-only dirt\necho staged-clean\n");
    g(["add", "app.sh"]);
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
    const base = g(["rev-parse", "HEAD"]).trim();
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\n# pre-existing header\necho base\n# new dirt\necho more\n");
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "adds a comment"]);
    let r = checkIn(dir, ["--base", base]);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /# new dirt/);
    assert.doesNotMatch(r.stdout, /# pre-existing header/);

    r = checkIn(dir, ["--base", "HEAD"]);
    assert.equal(r.status, 0, "no lines added since HEAD → clean");
  });
});

test("scoping: re-adding a moved comment line is flagged (new-line scoping)", () => {
  withTempRepo((dir, g) => {
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\necho base\n");
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "drop the comment"]);
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\n# pre-existing header\necho base\n");
    g(["add", "-A"]);
    const r = checkIn(dir, ["--staged"]);
    assert.equal(r.status, 1, "re-adding the dropped comment must be flagged");
    assert.match(r.stdout, /# pre-existing header/);
  });
});

test("scoping: deletions-only staged changes are clean", () => {
  withTempRepo((dir, g) => {
    writeFileSync(join(dir, "app.sh"), "#!/bin/sh\necho base\n");
    g(["add", "-A"]);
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
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "base"]);
    writeFileSync(join(dir, "plain.mjs"), "const a = 1;\n// pre-existing\nconst b = 2;\nconst c = 3;\n");
    writeFileSync(join(dir, "評論.mjs"), "const z = 1;\n// banned in quoted path\n");
    g(["add", "-A"]);
    const r = checkIn(dir, ["--staged"]);
    assert.equal(r.status, 1, `the quoted-path comment must be flagged, got:\n${r.stdout}${r.stderr}`);
    assert.ok(r.stdout.startsWith("評論.mjs:2"), `finding must be attributed to the quoted file, got:\n${r.stdout}`);
    assert.deepEqual(flaggedLines(r), [2]);
    assert.doesNotMatch(r.stdout, /plain\.mjs/, "plain.mjs must contribute no finding");
    assert.doesNotMatch(r.stdout, /pre-existing/, "the untouched base line must not be flagged");
  });
});

test("scoping: a type-change entry costs its own record, not every file after it (#2064)", () => {
  withTempRepo((dir, g) => {
    writeFileSync(join(dir, "t.mjs"), "export const a = 1;\n");
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "regular file"]);
    rmSync(join(dir, "t.mjs"));
    symlinkSync("/dev/null", join(dir, "t.mjs"));
    g(["add", "-A"]);
    assert.match(g(["diff", "--cached", "--name-status"]), /^T\s+t\.mjs/m, "the fixture must carry a type change");
    writeFileSync(join(dir, "zzz-after.mjs"), "export const z = 1;\n// banned after the T entry\nexport const y = 2;\n");
    g(["add", "-A"]);
    const r = checkIn(dir, ["--staged"]);
    assert.equal(r.status, 1, `the file sorted after the T entry must be gated, got:\n${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /zzz-after\.mjs:2/);
  });
});

test("scoping: --base gates the committed files after a type change too (#2064)", () => {
  withTempRepo((dir, g) => {
    writeFileSync(join(dir, "t.mjs"), "export const a = 1;\n");
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "regular file"]);
    const base = g(["rev-parse", "HEAD"]).trim();
    rmSync(join(dir, "t.mjs"));
    symlinkSync("/dev/null", join(dir, "t.mjs"));
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "type change"]);
    writeFileSync(join(dir, "zzz-after.mjs"), "export const z = 1;\n// banned after the T entry\nexport const y = 2;\n");
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "type change plus banned comment"]);
    assert.match(g(["diff", "--name-status", base, "HEAD"]), /^T\s+t\.mjs/m, "the range must carry a type change");
    const r = checkIn(dir, ["--base", base]);
    assert.equal(r.status, 1, `the committed range's later files must be gated, got:\n${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /zzz-after\.mjs:2/);
  });
});

test("scoping: a type change's own new content is gated, not only the files after it (#2064)", () => {
  withTempRepo((dir, g) => {
    symlinkSync("/dev/null", join(dir, "s.mjs"));
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "symlink"]);
    rmSync(join(dir, "s.mjs"));
    writeFileSync(join(dir, "s.mjs"), "export const a = 1;\n// banned in the symlink-turned-file\nexport const b = 2;\n");
    g(["add", "-A"]);
    assert.match(g(["diff", "--cached", "--name-status"]), /^T\s+s\.mjs/m, "the fixture must carry a type change");
    const r = checkIn(dir, ["--staged"]);
    assert.equal(r.status, 1, `the type-changed file's own content must be gated, got:\n${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /s\.mjs:2/);
  });
});

test("scoping: an unmerged entry costs its own record, not every file after it (#2064)", () => {
  withTempRepo((dir, g) => {
    const trunk = g(["rev-parse", "--abbrev-ref", "HEAD"]).trim();
    writeFileSync(join(dir, "c.txt"), "common\n");
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "common ancestor"]);
    g(["checkout", "-q", "-b", "side"]);
    writeFileSync(join(dir, "c.txt"), "side\n");
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "side"]);
    g(["checkout", "-q", trunk]);
    writeFileSync(join(dir, "c.txt"), "main\n");
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "main"]);
    spawnSync("git", ["merge", "side"], { cwd: dir, encoding: "utf8" });
    assert.match(g(["status", "--porcelain"]), /^UU c\.txt/m, "the fixture must be a live conflict");
    writeFileSync(join(dir, "zzz-after.mjs"), "export const z = 1;\n// banned after the U entry\nexport const y = 2;\n");
    g(["add", "zzz-after.mjs"]);
    assert.match(g(["diff", "--cached", "--name-status"]), /^U\tc\.txt/m, "the index must still carry the unmerged entry");
    const mid = checkIn(dir, ["--staged"]);
    assert.equal(mid.status, 1, `the file sorted after the unmerged entry must be gated, got:\n${mid.stdout}${mid.stderr}`);
    assert.match(mid.stdout, /zzz-after\.mjs:2/);
    g(["checkout", "--ours", "--", "c.txt"]);
    g(["add", "-A"]);
    const resolved = checkIn(dir, ["--staged"]);
    assert.equal(resolved.status, 1, `resolving the conflict must keep the finding, got:\n${resolved.stdout}${resolved.stderr}`);
    assert.match(resolved.stdout, /zzz-after\.mjs:2/);
  });
});

test("scoping: a skipped unclassified entry costs both sides of the list, not the parse (#2064)", () => {
  withTempRepo((dir, g) => {
    writeFileSync(join(dir, "t.mjs"), "export const a = 1;\n");
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "regular file"]);
    rmSync(join(dir, "t.mjs"));
    symlinkSync("/dev/null", join(dir, "t.mjs"));
    g(["add", "-A"]);
    writeFileSync(join(dir, "aaa-before.mjs"), "export const a = 1;\n// banned before the T entry\n");
    writeFileSync(join(dir, "zzz-after.mjs"), "export const z = 1;\n// banned after the T entry\n");
    g(["add", "-A"]);
    const r = checkIn(dir, ["--staged"]);
    assert.equal(r.status, 1, `both sides of the unclassified entry must be gated, got:\n${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /aaa-before\.mjs:2/);
    assert.match(r.stdout, /zzz-after\.mjs:2/);
  });
});

test("scoping: --base (the CI floor) gates quote-char and backslash-quoted paths too (#297)", () => {
  withTempRepo((dir, g) => {
    const base = g(["rev-parse", "HEAD"]).trim();
    writeFileSync(join(dir, "q\".mjs"), "const q = 1;\n// banned in quote-char path\n");
    writeFileSync(join(dir, "back\\slash.mjs"), "const b = 1;\n// banned in backslash path\n");
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "quoted names"]);
    const r = checkIn(dir, ["--base", base]);
    assert.equal(r.status, 1, `quoted paths must be gated on the CI layer, got:\n${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /q"\.mjs:2/);
    assert.match(r.stdout, /back\\slash\.mjs:2/);
  });
});
