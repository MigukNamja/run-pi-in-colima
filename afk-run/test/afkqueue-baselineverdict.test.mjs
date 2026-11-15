/**
 * baseline verdict edges: over-target runs count and comment in pairs, the verdict line always prints, misconfiguration fails closed, the default gate is the whole-tree executor
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  defaultBaselineGate, fixture, fakeGh, runQ,
  baselineRecordOf,
} from "./afkqueue-helpers.mjs";

test("#601 over-target baselines are counted, never refused: two consecutive open one issue, the next pair comments it", async () => {
  const h = fixture();
  try {
    const gh = fakeGh();
    const slowGate = { argv: ["sleep", "0.6"], timeoutSecs: 5, targetSecs: 0 };
    await runQ(h, { gh, run: async () => ({ iterations: [] }), baselineGate: slowGate });
    assert.equal(gh.creates.length, 0, "one overrun is only counted");
    let rec = baselineRecordOf(h);
    assert.equal(rec.overTarget, true);
    const streakPath = join(h.dir, ".sandcastle", "host-baseline-overruns.json");
    assert.equal(JSON.parse(readFileSync(streakPath, "utf8")).streak, 1);
    await runQ(h, { gh, run: async () => ({ iterations: [] }), baselineGate: slowGate });
    assert.equal(gh.creates.length, 1, "two consecutive overruns open one issue");
    const create = gh.creates[0];
    assert.equal(create.title, "AFK host baseline exceeds its 5-minute target");
    assert.deepEqual(create.labels, ["ready-for-human"]);
    assert.match(create.body, /<!-- afk:baseline-overrun -->/);
    assert.equal((create.body.match(/^- /gm) ?? []).length, 2, "the issue lists the two overrun records");
    assert.equal(JSON.parse(readFileSync(streakPath, "utf8")).streak, 0, "firing resets the streak");
    await runQ(h, { gh, run: async () => ({ iterations: [] }), baselineGate: slowGate });
    await runQ(h, { gh, run: async () => ({ iterations: [] }), baselineGate: slowGate });
    assert.equal(gh.creates.length, 1, "no second issue while one is open");
    assert.equal(gh.comments.length, 1, "the next pair updates the open issue");
    assert.equal(gh.comments[0].number, create.number);
  } finally {
    h.cleanup();
  }
});

test("#601 a baseline over the target still reports its verdict line, and a fast baseline resets the overrun streak", async () => {
  const h = fixture();
  try {
    const gh = fakeGh();
    await runQ(h, { gh, run: async () => ({ iterations: [] }), baselineGate: { argv: ["sleep", "0.6"], timeoutSecs: 5, targetSecs: 0 } });
    await runQ(h, { gh, run: async () => ({ iterations: [] }), baselineGate: { argv: ["true"], timeoutSecs: 5, targetSecs: 0 } });
    assert.equal(gh.creates.length, 0, "the streak broke — one fast run between overruns is not consecutive");
    const streakPath = join(h.dir, ".sandcastle", "host-baseline-overruns.json");
    assert.equal(JSON.parse(readFileSync(streakPath, "utf8")).streak, 0);
  } finally {
    h.cleanup();
  }
});

test("#601 a misconfigured baseline gate fails closed as red-suite, and a crashed baseline phase stops the night unknown", async () => {
  const h = fixture();
  try {
    const gh = fakeGh();
    let ran = false;
    const { r, err } = await runQ(h, {
      gh,
      run: async () => {
        ran = true;
        return { iterations: [] };
      },
      baselineGate: { argv: [], timeoutSecs: 5, targetSecs: 300 },
    });
    assert.equal(r.exitCode, 1);
    assert.equal(r.stopReason, "host baseline red-suite — no ticket session starts until the repair path has run");
    assert.equal(ran, false);
    assert.equal(gh.creates.length, 0, "a misconfigured baseline gate buys no repair run — there is no failing evidence to work from");
    assert.equal(baselineRecordOf(h).note, "misconfigured baseline gate");
  } finally {
    h.cleanup();
  }

  const h2 = fixture();
  try {
    mkdirSync(join(h2.dir, ".sandcastle", "host-baseline.json"), { recursive: true });
    const { r, err } = await runQ(h2, {
      gh: fakeGh(),
      run: async () => ({ iterations: [] }),
    });
    assert.equal(r.exitCode, 1, "a crashed baseline check is not a green light — the night stops");
    assert.equal(r.stopReason, "host baseline crashed — no ticket session starts");
    assert.match(err, /the host baseline phase crashed \(.*\) — the tree is unchecked, so the night stops rather than writing on it/);
  } finally {
    h2.cleanup();
  }
});

test("#601 the default baseline gate is the whole-tree gate's executor under the same bound", () => {
  const gate = defaultBaselineGate({});
  assert.deepEqual(gate.argv, ["npm", "run", "verify", "--", "--all", "--strict"]);
  assert.equal(gate.timeoutSecs, 600);
  assert.equal(gate.targetSecs, 300);
  const tuned = defaultBaselineGate({ AFK_TEST_TIMEOUT_SECS: "900" });
  assert.equal(tuned.timeoutSecs, 900, "the baseline shares the boundary's AFK_TEST_TIMEOUT_SECS bound");
  const bad = defaultBaselineGate({ AFK_TEST_TIMEOUT_SECS: "gibberish" });
  assert.equal(bad.timeoutSecs, 600, "an unparsable bound falls back to the boundary's default");
});
