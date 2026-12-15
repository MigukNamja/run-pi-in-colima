/**
 * #658: the function-length ratchet — the ceiling is 75 lines, inclusive,
 * held by `.functionlength-baseline.json` as a shrink-only over-count:
 * a rise refuses, a
 * rebaseline can only lower it (a raise needs the explicit `--reset
 * --grew-because` pair), CCN 10 is absolute and never recorded, and a
 * paid-down offender never blocks the shrink.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RATCHET, ceilings, censusLine, fnLines, fnTree, runCcnscan, runFn, scanJson, REPO } from "./helpers.mjs";

function risenTree() {
  const root = fnTree({ "a.mjs": fnLines(80), "b.mjs": fnLines(90) }, 2);
  writeFileSync(join(root, "c.mjs"), fnLines(85));
  return root;
}

test("#658: the function-length ceiling edge is inclusive — a function AT it is not over it, one line more is", () => {
  const root = fnTree({ "edge.mjs": fnLines(ceilings().lines) }, 0);
  try {
    const at = runFn([root, "--fail"]);
    assert.equal(at.status, 0, `stdout: ${at.stdout}\nstderr: ${at.stderr}`);
    const limit = ceilings();
    assert.ok(at.stdout.includes(`CCN > ${limit.ccn} or > ${limit.lines} lines`), "the header states the ceiling the gate applied");
    assert.match(censusLine(at.stdout), /^files=1 functions=1 ccn-over=0 length-over=0 recorded=0$/, "at the edge is not over it");
    writeFileSync(join(root, "edge.mjs"), fnLines(limit.lines + 1));
    const over = runFn([root, "--fail"]);
    assert.equal(over.status, 1, `one line past the edge must refuse: ${over.stdout}`);
    assert.match(over.stdout, new RegExp(`edge\\.mjs:1 long ccn=1 lines=${limit.lines + 1}`), "the refusal names the offender and its length");
    assert.match(censusLine(over.stdout), /ccn-over=0 length-over=1 recorded=0$/, "the census names which ceiling the offender broke, and the count it is held against");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#658: a missing ratchet is no refusal on a clean tree and an exit 2 on an over-ceiling one — never a silent pass", () => {
  const dirty = fnTree({ "big.mjs": fnLines(100) }, null);
  const clean = fnTree({ "ok.mjs": fnLines(10) }, null);
  try {
    const refused = runFn([dirty, "--fail"]);
    assert.equal(refused.status, 2, `stdout: ${refused.stdout}\nstderr: ${refused.stderr}`);
    assert.match(refused.stderr, /the baseline is missing — 1 functions are over the ceiling/);
    assert.equal(runFn([clean, "--fail"]).status, 0, "a tree with no debt needs no recorded total — a provisioned repo or a fixture passes without one");
  } finally {
    rmSync(dirty, { recursive: true, force: true });
    rmSync(clean, { recursive: true, force: true });
  }
});

test("#658: the over-count ratchet holds at the record, and a new offender refuses under it", () => {
  const root = fnTree({ "a.mjs": fnLines(80), "b.mjs": fnLines(90) }, 2);
  try {
    assert.equal(runFn([root, "--fail"]).status, 0, "at the recorded count the gate passes");
    assert.equal(JSON.parse(runFn([root, "--json", "--all"]).stdout).counts.recorded, 2, "the census reports the record it judged against");
    writeFileSync(join(root, "c.mjs"), fnLines(85));
    const risen = runFn([root, "--fail"]);
    assert.equal(risen.status, 1, "a new over-ceiling function must refuse even though the ceiling is recorded");
    assert.match(censusLine(risen.stdout), /ccn-over=0 length-over=3 recorded=2$/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#658: a rebaseline cannot legalize a rise, and --reset --grew-because is the one way up", () => {
  const root = risenTree();
  try {
    const raise = runFn([root, "--rebaseline-functions"]);
    assert.equal(raise.status, 2, "the ratchet is shrink-only: a rebaseline cannot legalize a rise");
    assert.match(raise.stderr, /the total would rise from 2 to 3/);
    assert.deepEqual(JSON.parse(readFileSync(join(root, RATCHET), "utf8")), { total: 2 }, "the refused rebaseline wrote nothing");
    const unargued = runFn([root, "--rebaseline-functions", "--reset"]);
    assert.equal(unargued.status, 2);
    assert.match(unargued.stderr, /--reset needs --grew-because/);
    const raised = runFn([root, "--rebaseline-functions", "--reset", "--grew-because", "a planted third offender"]);
    assert.equal(raised.status, 0, `stderr: ${raised.stderr}`);
    assert.match(raised.stdout, /reset: the total rises from 2 to 3 — reason: a planted third offender/);
    assert.deepEqual(JSON.parse(readFileSync(join(root, RATCHET), "utf8")), { total: 3 });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#658: the file ceiling takes no ratchet flag — --rebaseline belonged to the deleted file baseline", () => {
  const root = risenTree();
  try {
    const gone = runFn([root, "--rebaseline"]);
    assert.equal(gone.status, 2, "there is no file baseline to write, and the flag is refused rather than silently ignored");
    assert.match(gone.stderr, /unrecognized arguments/, "argparse names the flag it does not know");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#658: a cleave landing lowers the recorded count without ceremony", () => {
  const root = fnTree({ "a.mjs": fnLines(80), "b.mjs": fnLines(90), "c.mjs": fnLines(85) }, 3);
  try {
    rmSync(join(root, "c.mjs"));
    const lowered = runFn([root, "--rebaseline-functions"]);
    assert.equal(lowered.status, 0, `stderr: ${lowered.stderr}`);
    assert.deepEqual(JSON.parse(readFileSync(join(root, RATCHET), "utf8")), { total: 2 }, "a cleave landing lowers the count without ceremony — that is the wave paying the debt");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#658: a missing ratchet is not a raise from nothing", () => {
  const virgin = fnTree({ "a.mjs": fnLines(80) }, null);
  try {
    const fromNothing = runFn([virgin, "--rebaseline-functions"]);
    assert.equal(fromNothing.status, 2, "a missing ratchet is not a raise from nothing");
    assert.match(fromNothing.stderr, /is missing, so there is no prior total/);
    const seeded = runFn([virgin, "--rebaseline-functions", "--reset", "--grew-because", "the fixture has no baseline yet"]);
    assert.equal(seeded.status, 0, `stderr: ${seeded.stderr}`);
    assert.deepEqual(JSON.parse(readFileSync(join(virgin, RATCHET), "utf8")), { total: 1 });
  } finally {
    rmSync(virgin, { recursive: true, force: true });
  }
});

test("#658: the shipped tree passes the flip through the ratchet, and the census agrees with the baseline on disk", () => {
  const r = runCcnscan([".", "--fail"]);
  assert.equal(r.status, 0, `stdout: ${r.stdout}\nstderr: ${r.stderr}`);
  const m = censusLine(r.stdout).match(/^files=(\d+) functions=(\d+) ccn-over=(\d+) length-over=(\d+) recorded=(\d+)$/);
  assert.ok(m, `the census line: ${censusLine(r.stdout)}`);
  assert.equal(Number(m[3]), 0, "this tree carries no complexity offender — CCN 10 is absolute, so one would refuse regardless of the record");
  assert.ok(Number(m[4]) <= Number(m[5]), "the length over-count never rises past the record");
  assert.equal(JSON.parse(readFileSync(join(REPO, RATCHET), "utf8")).total, Number(m[5]), "the recorded total is the baseline on disk");
  const json = scanJson(REPO).counts;
  assert.equal(json.length_over, Number(m[4]), "the json census and the table count the same functions");
  assert.equal(json.ccn_over, Number(m[3]));
});

test("#658: CCN 10 is absolute — an over-complex function refuses, and no rebaseline can record it away", () => {
  const root = fnTree({ "deep.mjs": `export function deep(n) {\n${Array.from({ length: ceilings().ccn + 2 }, (_, i) => `  if (n === ${i}) return ${i};`).join("\n")}\n  return -1;\n}\n` }, 0);
  try {
    const refused = runFn([root, "--fail"]);
    assert.equal(refused.status, 1, `stdout: ${refused.stdout}\nstderr: ${refused.stderr}`);
    assert.match(censusLine(refused.stdout), /ccn-over=1 length-over=0 recorded=0/, "the census names the complexity offender — a shape the record never holds");
    const reset = runFn([root, "--rebaseline-functions", "--reset", "--grew-because", "planting a complexity offender"]);
    assert.equal(reset.status, 0, `stderr: ${reset.stderr}`);
    assert.deepEqual(JSON.parse(readFileSync(join(root, RATCHET), "utf8")), { total: 0 }, "the ratchet records length debt only, so the offender cannot be written into it");
    assert.equal(runFn([root, "--fail"]).status, 1, "and it still refuses after the rebaseline — CCN 10 has no record to hide behind");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#658: an offender that disappears never blocks — the gate passes on the shrink and a rebaseline records the fall", () => {
  const root = fnTree({ "gone.mjs": fnLines(100) }, 1);
  try {
    assert.equal(runFn([root, "--fail"]).status, 0);
    rmSync(join(root, "gone.mjs"));
    const shrunk = runFn([root, "--fail"]);
    assert.equal(shrunk.status, 0, "a paid-down function leaves the record ahead of the tree, which is the direction the ratchet wants");
    assert.match(censusLine(shrunk.stdout), /^files=0 functions=0 ccn-over=0 length-over=0 recorded=1$/, "the stale record is reported, never hidden");
    assert.equal(runFn([root, "--rebaseline-functions"]).status, 0);
    assert.deepEqual(JSON.parse(readFileSync(join(root, RATCHET), "utf8")), { total: 0 }, "the count follows the tree down to zero");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
