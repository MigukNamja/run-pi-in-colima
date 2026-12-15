import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { INCIDENT_WALL, LIB, runAfksyncScript, withCapture } from "./afksync-helpers.mjs";

test("scan matches the verbatim #158 incident wall and extracts the preserved branch", () => {
  const { f, cleanup } = withCapture(INCIDENT_WALL);
  try {
    const r = runAfksyncScript(`afksync_scan ${JSON.stringify(f)}`);
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "sandcastle/20261021-120510-f63f43\n");
  } finally {
    cleanup();
  }
});

test("scan matches a minimal one-line signature too (no wall around it)", () => {
  const { f, cleanup } = withCapture(
    "SyncError: Merge of 'sandcastle/20260101-000000-abcdef' onto 'main' failed.\n"
  );
  try {
    const r = runAfksyncScript(`afksync_scan ${JSON.stringify(f)}`);
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "sandcastle/20260101-000000-abcdef\n");
  } finally {
    cleanup();
  }
});

test("scan degrades on a missing capture file", () => {
  const r = runAfksyncScript("afksync_scan /nonexistent/afksync/nope.cap");
  assert.equal(r.status, 1);
  assert.equal(r.stdout, "");
});

test("scan degrades on a non-sync failure (the short-pointer path, not a wrong guide)", () => {
  const { f, cleanup } = withCapture("Error: Cannot find module '.sandcastle/main.mts'\n    at ...\n");
  try {
    const r = runAfksyncScript(`afksync_scan ${JSON.stringify(f)}`);
    assert.equal(r.status, 1);
    assert.equal(r.stdout, "");
  } finally {
    cleanup();
  }
});

test("scan degrades on an empty capture (a lost stderr tail must not fabricate a guide)", () => {
  const { f, cleanup } = withCapture("");
  try {
    const r = runAfksyncScript(`afksync_scan ${JSON.stringify(f)}`);
    assert.equal(r.status, 1);
  } finally {
    cleanup();
  }
});

test("scan degrades when the signature line carries no parseable branch (upstream reworded)", () => {
  const { f, cleanup } = withCapture("SyncError: Merge failed for an unknown reason.\n");
  try {
    const r = runAfksyncScript(`afksync_scan ${JSON.stringify(f)}`);
    assert.equal(r.status, 1);
  } finally {
    cleanup();
  }
});

test("guide: clean state (MID=0) — step 0 says clean and the preserved branch is interpolated", () => {
  const r = runAfksyncScript("afksync_guide sandcastle/20261021-120510-f63f43 0");
  assert.equal(r.status, 0);
  const out = r.stderr;
  assert.equal(r.stdout, "", "the guide is stderr-only — stdout stays clean for status tokens");
  assert.match(out, /your work is safe\./);
  assert.match(out, /Nothing has been deleted/);
  assert.match(out, /Preserved branch: sandcastle\/20261021-120510-f63f43/);
  assert.match(out, /Clean — no half-done merge/);
  assert.match(out, /#158/);
  assert.match(out, /index\.lock/);
  assert.match(out, /no git process is running/);
});

test("guide: clean state (MID=0) — the merge instruction precedes the delete, and the delete waits on the landed merge", () => {
  const out = runAfksyncScript("afksync_guide sandcastle/20261021-120510-f63f43 0").stderr;
  assert.match(out, /git rev-parse -q --verify MERGE_HEAD/);
  assert.match(out, /git merge sandcastle\/20261021-120510-f63f43/);
  assert.match(out, /git branch -D sandcastle\/20261021-120510-f63f43/);
  assert.ok(
    out.indexOf("once the merge has landed") < out.indexOf("git branch -D"),
    "the delete instruction must come after the once-the-merge-has-landed condition"
  );
  assert.ok(
    out.indexOf("git merge sandcastle/") < out.indexOf("git branch -D"),
    "the merge instruction must precede the delete instruction"
  );
});

test("guide: mid-merge state (MID=1) — step 0 demands finish-or-abort first (the state the upstream runbook breaks on)", () => {
  const r = runAfksyncScript("afksync_guide sandcastle/20261021-120510-f63f43 1");
  assert.equal(r.status, 0);
  const out = r.stderr;
  assert.match(out, /It IS mid-merge/);
  assert.match(out, /git merge --abort/);
  assert.match(out, /FIRST/);
  assert.doesNotMatch(out, /Clean — no half-done merge/);
});

test("guide: mid-merge verdict appears BEFORE step 1 (check first, then merge)", () => {
  const r = runAfksyncScript("afksync_guide sandcastle/x 1");
  const out = r.stderr;
  assert.ok(
    out.indexOf("It IS mid-merge") < out.indexOf("git merge sandcastle/x"),
    "step 0's verdict must precede step 1's merge"
  );
});

test("module's own actions: never merges, stashes, resets or deletes — the one repair it may run is dropping a stale AUTO_MERGE", () => {
  const src = readFileSync(LIB, "utf8");
  assert.doesNotMatch(src, /^\s*git (branch -D|merge |stash|reset|checkout |clean )/m, "the module never runs a merge, stash, reset, checkout or branch delete");
  assert.doesNotMatch(src, /rm -[rf]/, "the module never deletes files");
  const refWrites = src.match(/^\s*git update-ref [^\n]*/gm) ?? [];
  assert.equal(
    refWrites.length,
    1,
    `the module may write only one ref on its own — a stale AUTO_MERGE (a derived tree ref no operation needs once the tree is clean); found: ${refWrites.join(" | ")}`,
  );
  assert.match(refWrites[0], /^\s*git update-ref -d AUTO_MERGE(\s|$)/, "that one write must be the stale AUTO_MERGE deletion");
});
