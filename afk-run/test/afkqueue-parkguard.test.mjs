/**
 * Seam: the park guards (#821) — a parked ref that already exists, a worktree holding afk/staging, or a foreign ticket on
 * the strand each refuse the park with staging, the ref and the journal untouched; the first also stops the night.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BRANCH, fixture, fakeGh, fakeRun, runQ } from "./afkqueue-helpers.mjs";
import { parkStrand } from "../src/afkparked.mjs";

const HOT = "src/hotspot.mjs";
const readJournalFile = (dir) => { try { return readFileSync(join(dir, ".sandcastle", "afk.parked.json"), "utf8"); } catch { return null; } };
const PARKED = "afk/parked/712";
const hotShape = { argv: ["sh", "-c", `git cat-file -e ${BRANCH}:${HOT} 2>/dev/null && { echo 'CRITICAL ${HOT}:12 fn_ccn CCN 25 (was 20)' >&2; exit 1; }; exit 0`], timeoutSecs: 5 };

function seeded() {
  const h = fixture();
  h.git(["add", ".gitignore"]);
  h.git(["commit", "-q", "-m", "track the ignore file"]);
  return h;
}

const ticketWork = (h) => () => h.commitStagingAt(HOT, "#712: hot", "export const a = 1;\n");

test("#821 an existing parked ref refuses the park, leaves staging and the ref untouched, and stops the night", async () => {
  const h = seeded();
  try {
    const gh = fakeGh({ issues: [{ number: 712, title: "hot" }, { number: 713, title: "never reached" }] });
    const squat = h.rev("main");
    const planted = () => { ticketWork(h)(); h.git(["update-ref", `refs/heads/${PARKED}`, squat]); };
    const run = fakeRun(h, [planted, () => h.commitStagingAt(HOT, "#712: repair attempt", "export const a = 2;\n"), () => h.commitStagingAt(HOT, "#712: repair attempt 2", "export const a = 3;\n")]);
    const { r, out, err } = await runQ(h, { gh, run, shapeGate: hotShape });
    assert.equal(r.exitCode, 1);
    assert.equal(h.rev(PARKED), squat, "the existing parked ref is never overwritten");
    assert.equal(h.git(["log", "-1", "--format=%s", BRANCH]), "#712: repair attempt 2", "staging keeps the commits");
    assert.equal(readJournalFile(h.dir), null, "no parking journal is left behind");
    assert.match(out, /stop: .*parked ref .*already exists/);
    assert.match(err, /afk\/parked\/712/);
    assert.equal(gh.edits.filter((e) => e.number === 713).length, 0);
  } finally {
    h.cleanup();
  }
});

test("#821 a worktree with afk/staging checked out refuses the park and moves nothing", () => {
  const h = seeded();
  const wt = mkdtempSync(join(tmpdir(), "afk-wt-"));
  try {
    h.commitStagingAt(HOT, "#712: hot", "export const a = 1;\n");
    const tip = h.rev(BRANCH);
    h.git(["worktree", "add", "-q", join(wt, "w"), BRANCH]);
    const r = parkStrand({ root: h.dir, ticket: 712, kind: "shape", startTip: h.rev("main") });
    assert.equal(r.parked, false);
    assert.match(r.why, /checked out/);
    assert.equal(h.rev(BRANCH), tip);
    assert.equal(h.rev(PARKED), null);
  } finally {
    h.git(["worktree", "remove", "--force", join(wt, "w")]);
    rmSync(wt, { recursive: true, force: true });
    h.cleanup();
  }
});

test("#821 a strand carrying another ticket's commit is never parked", () => {
  const h = seeded();
  try {
    const start = h.rev("main");
    h.commitStagingAt("src/prior.mjs", "#700: prior", "export {};\n");
    h.commitStagingAt(HOT, "#712: hot", "export const a = 1;\n");
    const tip = h.rev(BRANCH);
    const r = parkStrand({ root: h.dir, ticket: 712, kind: "shape", startTip: start });
    assert.equal(r.parked, false);
    assert.match(r.why, /another ticket/);
    assert.equal(h.rev(BRANCH), tip);
    assert.equal(h.rev(PARKED), null);
  } finally {
    h.cleanup();
  }
});
