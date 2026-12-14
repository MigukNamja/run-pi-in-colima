/**
 * baseline verdict edges: over-target runs count and comment in pairs, the verdict line always prints, misconfiguration fails closed, the default gate is the whole-tree executor
 */
import { test, describe, before, after, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  defaultBaselineGate, fixture, fakeGh, runQ,
  baselineRecordOf,
} from "./afkqueue-helpers.mjs";
import { BASELINE_OVERRUN_TAG, handleBaselineOverrun, readOverrunRecord } from "../../src/afkq/afkq-baselinerecord.mjs";

describe("#601 over-target baselines are counted, never refused: two consecutive open one issue, the next pair comments it", () => {
  let h, gh, create, streakPath, firstCount, firstRecord, firstStreak, secondCount, secondStreak, lateCount, lateComments, createNumber;
  before(async () => {
    h = fixture();
    gh = fakeGh();
    const slowGate = { argv: ["sleep", "0.6"], timeoutSecs: 5, targetSecs: 0 };
    await runQ(h, { gh, run: async () => ({ iterations: [] }), baselineGate: slowGate });
    firstCount = gh.creates.length;
    firstRecord = baselineRecordOf(h);
    streakPath = join(h.dir, ".sandcastle", "host-baseline-overruns.json");
    firstStreak = JSON.parse(readFileSync(streakPath, "utf8")).streak;
    await runQ(h, { gh, run: async () => ({ iterations: [] }), baselineGate: slowGate });
    secondCount = gh.creates.length;
    create = gh.creates[0];
    secondStreak = JSON.parse(readFileSync(streakPath, "utf8")).streak;
    await runQ(h, { gh, run: async () => ({ iterations: [] }), baselineGate: slowGate });
    await runQ(h, { gh, run: async () => ({ iterations: [] }), baselineGate: slowGate });
    lateCount = gh.creates.length;
    lateComments = gh.comments.length;
    createNumber = create?.number;
  });
  after(() => h?.cleanup());

  it("counts one overrun without opening an issue", () => {
    assert.equal(firstCount, 0, "one overrun is only counted");
    assert.equal(firstRecord.overTarget, true);
    assert.equal(firstStreak, 1);
  });

  it("opens one issue for two consecutive overruns and resets the streak", () => {
    assert.equal(secondCount, 1, "two consecutive overruns open one issue");
    assert.equal(create.title, "AFK host baseline exceeds its 5-minute target");
    assert.deepEqual(create.labels, ["ready-for-human"]);
    assert.match(create.body, /<!-- afk:baseline-overrun -->/);
    assert.equal((create.body.match(/^- /gm) ?? []).length, 2, "the issue lists the two overrun records");
    assert.equal(secondStreak, 0, "firing resets the streak");
  });

  it("comments the open issue instead of filing a second", () => {
    assert.equal(lateCount, 1, "no second issue while one is open");
    assert.equal(lateComments, 1, "the next pair updates the open issue");
    assert.equal(gh.comments[0].number, createNumber);
  });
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

test("#1897 a filed overrun issue whose streak reset fails says so, and the next overrun comments that issue rather than filing a second", async () => {
  const h = fixture();
  try {
    const streakPath = join(h.dir, ".sandcastle", "host-baseline-overruns.json");
    writeFileSync(streakPath, JSON.stringify({ streak: 1, overruns: [] }));
    const staged = `${streakPath}.${process.pid}.tmp`;
    const open = [];
    const creates = [];
    const comments = [];
    const gh = async (args) => {
      if (args[0] === "issue" && args[1] === "list") return JSON.stringify(open);
      if (args[0] === "issue" && args[1] === "create") {
        creates.push(args[3]);
        open.push({ number: 77, body: `<!-- ${BASELINE_OVERRUN_TAG} -->` });
        mkdirSync(staged);
        return "https://github.com/t/t/issues/77\n";
      }
      if (args[0] === "issue" && args[1] === "comment") {
        comments.push(Number(args[2]));
        return "";
      }
      throw new Error(`fake gh: unexpected call ${args.join(" ")}`);
    };
    let err = "";
    const run = () => handleBaselineOverrun({
      path: streakPath,
      gh,
      record: { ranAt: "2026-01-01T00:00:00.000Z", sha: "a".repeat(40), durationSecs: 311, verdict: "red-suite" },
      targetSecs: 300,
      errOut: { write: (t) => { err += t; } },
    });
    await run();
    assert.match(err, /filed the baseline-overrun issue #77/);
    assert.match(err, /the streak could not be cleared at .*host-baseline-overruns\.json/);
    assert.match(err, /it stays at 2 and the next over-target baseline adds another note to the same issue/);
    assert.doesNotMatch(err, /could not be filed/);
    assert.equal(readOverrunRecord(streakPath).streak, 2, "a failed reset keeps the streak on disk");

    rmSync(staged, { recursive: true });
    err = "";
    await run();
    assert.equal(creates.length, 1, "the issue is filed once");
    assert.deepEqual(comments, [77], "the next overrun comments the issue it filed instead of filing a second");
    assert.match(err, /added the latest overrun pair to the open issue #77/);
    assert.equal(readOverrunRecord(streakPath).streak, 0);
  } finally {
    h.cleanup();
  }
});

test("#1897 an overrun issue that could not be filed keeps the streak and never reaches the reset", async () => {
  const h = fixture();
  try {
    const streakPath = join(h.dir, ".sandcastle", "host-baseline-overruns.json");
    writeFileSync(streakPath, JSON.stringify({ streak: 1, overruns: [] }));
    let err = "";
    const gh = async () => {
      throw new Error("gh: list down");
    };
    await handleBaselineOverrun({
      path: streakPath,
      gh,
      record: { ranAt: "2026-01-01T00:00:00.000Z", sha: "a".repeat(40), durationSecs: 311, verdict: "red-suite" },
      targetSecs: 300,
      errOut: { write: (t) => { err += t; } },
    });
    assert.match(err, /the baseline-overrun issue could not be filed \(gh: list down\)/);
    assert.doesNotMatch(err, /the streak could not be cleared/, "a failed filing never reaches the reset");
    assert.equal(readOverrunRecord(streakPath).streak, 2, "the streak is kept for the next over-target baseline");
  } finally {
    h.cleanup();
  }
});

test("#601 the default baseline gate is the whole-tree gate's executor under the same bound", () => {
  const gate = defaultBaselineGate({});
  assert.deepEqual(gate.argv, ["npm", "run", "verify", "--", "--all", "--strict"]);
  assert.equal(gate.timeoutSecs, 900);
  assert.equal(gate.targetSecs, 300);
  const tuned = defaultBaselineGate({ AFK_TEST_TIMEOUT_SECS: "900" });
  assert.equal(tuned.timeoutSecs, 900, "the baseline shares the boundary's AFK_TEST_TIMEOUT_SECS bound");
  const bad = defaultBaselineGate({ AFK_TEST_TIMEOUT_SECS: "gibberish" });
  assert.equal(bad.timeoutSecs, 900, "an unparsable bound falls back to the boundary's default");
});
