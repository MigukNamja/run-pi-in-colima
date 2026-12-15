import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { makeAfkreportRepo, runAfkreportScript, NO_GH, banner } from "./afkreport-helpers.mjs";

test("#261: a refused sync with staged commits never says 'nothing to sync' — the staged work is attributed from its subjects", () => {
  const { dir, git } = makeAfkreportRepo();
  try {
    const r = runAfkreportScript(dir, [
      "afkreport_pin_base",
      "git checkout -q -b afk/staging",
      'git commit -q --allow-empty -m "#261: staged, never landed"',
      "git checkout -q main",
      'afkreport_emit "$AFKREPORT_BASE" "$AFKREPORT_HOSTBRANCH" out.log',
    ].join("\n"), { stub: NO_GH });
    assert.equal(r.status, 0, r.stderr);
    const sha7 = git(["rev-parse", "--short", "afk/staging"]);
    const out = readFileSync(join(dir, "out.log"), "utf8");
    assert.match(out, /◆ ISSUE #261 staged — 1 commit, not yet merged\n    on afk\/staging, not yet merged into main · tracker state: tracker unavailable · /);
    assert.match(out, new RegExp(`${sha7.replace(/\+/g, "\\$&")} "#261: staged, never landed"`));
    assert.match(out, /■ RUN END — sync refused: 1 issue staged \(1 commit\)\n    on afk\/staging; nothing reached main yet; recovery guide above/);
    assert.ok(!out.includes("nothing to sync"), "the false wording is retired");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#261: staged commits without the #<n>: convention still report the refusal, with the commit count", () => {
  const { dir } = makeAfkreportRepo();
  try {
    const r = runAfkreportScript(dir, [
      "afkreport_pin_base",
      "git checkout -q -b afk/staging",
      'git commit -q --allow-empty -m "unattributed staged work"',
      "git checkout -q main",
      'afkreport_emit "$AFKREPORT_BASE" "$AFKREPORT_HOSTBRANCH" out.log',
    ].join("\n"), { stub: NO_GH });
    assert.equal(r.status, 0, r.stderr);
    const out = readFileSync(join(dir, "out.log"), "utf8");
    assert.match(out, /■ RUN END — sync refused: 1 commit staged\n    on afk\/staging, no "#<n>:" subjects; nothing reached main yet; recovery guide above/);
    assert.ok(!out.includes("nothing to sync"), "the false wording is retired");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#261: a true zero (no synced commits, staging empty or absent) keeps the 'nothing to sync' wording", () => {
  const { dir } = makeAfkreportRepo();
  try {
    const r = runAfkreportScript(dir, 'afkreport_pin_base\nafkreport_emit "$AFKREPORT_BASE" "$AFKREPORT_HOSTBRANCH" out.log\n');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(
      readFileSync(join(dir, "out.log"), "utf8"),
      banner("■ RUN END — nothing to sync", "no agent commits reached main; issue attribution unavailable"),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#181 sync-failed line: the human log states the failure with the preserved branch", () => {
  const { dir } = makeAfkreportRepo();
  try {
    const r = runAfkreportScript(dir, 'afkreport_sync_failed "sandcastle/20261022-085941-3faad7" "main" out.log\n');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(
      readFileSync(join(dir, "out.log"), "utf8"),
      banner("■ RUN END — sync failed: nothing reached the host branch", "nothing reached main; branch preserved: sandcastle/20261022-085941-3faad7; attribution unavailable; recovery guide on the terminal"),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
