import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { humanOnlyLine, humanOnlySetting } from "../../src/afkq/afkq-settings.mjs";
import { nightReport } from "../../src/afkq/afkq-nightreport.mjs";
import { humanOnlyMode } from "../../src/afkq/afkq-loop.mjs";
import { fixture, fakeGh, fakeRun, runQ } from "./afkqueue-helpers.mjs";

test("#867 the resolver: unset, 0 and junk are off; 1 is on; junk is named", () => {
  assert.deepEqual(humanOnlySetting(undefined), { on: false, warning: null });
  assert.deepEqual(humanOnlySetting(""), { on: false, warning: null });
  assert.deepEqual(humanOnlySetting("0"), { on: false, warning: null });
  assert.deepEqual(humanOnlySetting("1"), { on: true, warning: null });
  const junk = humanOnlySetting("yes");
  assert.equal(junk.on, false);
  assert.match(junk.warning, /AFK_HUMAN_ONLY=yes is not 0 or 1/);
});

test("#867 humanOnlyMode prints the startup line for an invalid value only", () => {
  const prior = process.env.AFK_HUMAN_ONLY;
  try {
    const lines = [];
    const errOut = { write: (s) => lines.push(s) };
    process.env.AFK_HUMAN_ONLY = "2";
    assert.equal(humanOnlyMode({ humanOnly: undefined, errOut }), false);
    assert.equal(lines.length, 1);
    process.env.AFK_HUMAN_ONLY = "1";
    assert.equal(humanOnlyMode({ humanOnly: undefined, errOut }), true);
    assert.equal(lines.length, 1);
    assert.equal(humanOnlyMode({ humanOnly: false, errOut }), false);
  } finally {
    if (prior === undefined) delete process.env.AFK_HUMAN_ONLY;
    else process.env.AFK_HUMAN_ONLY = prior;
  }
});

test("#867 the night report states the mode", () => {
  const base = { startedAt: "2026-01-01T00:00:00.000Z", deadlineMinutes: 0, landings: [], parkedTonight: [], sessions: {}, watchdogs: [] };
  const args = { stopReason: "x", summary: { landed: 0, skipped: 0, absorbed: 0, failed: 0 }, strandCount: 0, refusalKind: null, now: () => 0, root: "/nonexistent" };
  assert.match(nightReport({ ...args, night: { ...base, humanOnly: false } }), /^human-only: OFF$/m);
  assert.match(nightReport({ ...args, night: { ...base, humanOnly: true } }), /^human-only: ON$/m);
  assert.equal(humanOnlyLine(true), "human-only: ON");
});

test("#867 the launch line and night.md state the mode, read from the env when no override is given", async () => {
  for (const [humanOnlyEnv, word] of [[undefined, "OFF"], ["0", "OFF"], ["1", "ON"], ["bogus", "OFF"]]) {
    const h = fixture();
    try {
      const gh = fakeGh({ issues: [{ number: 260, title: "a" }] });
      const run = fakeRun(h, [(p) => h.commitStaging(`#${p.match(/\*\*Ticket #(\d+):/)[1]}: work`)], []);
      const { err } = await runQ(h, { gh, run, humanOnlyEnv });
      assert.match(err, new RegExp(`AFK queue: human-only: ${word}`));
      assert.equal(/is not 0 or 1/.test(err), humanOnlyEnv === "bogus");
      const night = readFileSync(join(h.dir, ".sandcastle", "outbox", "night.md"), "utf8");
      assert.match(night, new RegExp(`^human-only: ${word}$`, "m"));
    } finally {
      h.cleanup();
    }
  }
});

test("#867 the generated launcher forwards nothing of the flag into the sandbox", () => {
  const wiring = readFileSync(new URL("../../../bin/lib/slice/afkslicelib/wiring.sh", import.meta.url), "utf8");
  assert.doesNotMatch(wiring, /AFK_HUMAN_ONLY/);
});
